import { classifyStoredComponents, maxEvidenceRows } from './component-classifier-adapter';
import { physicalSigningKey, physicalSourceMessage, signPhysicalValue } from './physical-component-proof';
import { HttpError } from './notbgg-admin-api';
import { commitSharedQuantity, confirmedQuantityOperationStatus, logQuantityError, quantityFingerprint,
    recoverQuantityResult } from './shared-quantity-commit';
import { currentQuantityEpoch, parseQuantityBaseline, previewSharedQuantity, verifyQuantityPreview } from './shared-quantity-preview';

import { componentKinds, findComponentKind, componentUnits, maxComponentQuantity, isCountDate } from './physical-component-values';
import { changeComponentApplicability } from './component-applicability';
import { evaluateBoxCompletion } from './box-completion';
import { boxDecisionStatements, completeCopies, evaluatedBox, executeBoxBatch, predictBox, readBoxWrite } from './box-completion-write';

const evidenceSize = `(
    (SELECT COUNT(*) FROM v2_component_definitions) +
    (SELECT COUNT(*) FROM collection_components) +
    (SELECT COUNT(*) FROM collection_items) +
    (SELECT COUNT(*) FROM v2_collection_items) +
    (SELECT COUNT(*) FROM v2_legacy_id_map
        WHERE (legacy_table = 'collection_components' AND target_table = 'v2_component_definitions')
           OR (legacy_table = 'collection_items' AND target_table = 'v2_collection_items'))
)`;

function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
        throw new HttpError(400, 'INVALID_COMPONENT_INPUT');
    }
    return value;
}

function fields(body: Record<string, unknown>, allowed: string[]) {
    if (Object.keys(body).some(key => !allowed.includes(key))) throw new HttpError(400, 'UNKNOWN_FIELD');
}

function editAttributes(body: Record<string, unknown>) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const type = body.type as typeof componentKinds[number]['legacy_type'];
    const unit = body.unit as typeof componentUnits[number];
    // The quantity path receives the stored coarse type, which for rulebook, score pad, reference
    // sheet and insert kinds is booklet/sheet/insert; accept every coarse type the dictionary maps to.
    if (!name || name.length > 160 || !componentKinds.some(kind => kind.legacy_type === type) || !componentUnits.includes(unit)
        // Q337: cards must be counted in cards, but mats and maps may also be counted in sheets ("張").
        // Card-only logic (classifier, sleeves, public counts) checks type AND unit, so this stays safe.
        || (type === 'card' && unit !== 'card')) throw new HttpError(400, 'INVALID_COMPONENT_INPUT');
    return { name, type, unit };
}

function kindAttributes(body: Record<string, unknown>) {
    const kind = findComponentKind(body.type);
    if (!kind) throw new HttpError(400, 'INVALID_COMPONENT_INPUT');
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const unit = body.unit as typeof componentUnits[number];
    if (!name || name.length > 160 || !componentUnits.includes(unit) || (kind.code === 'card' && unit !== 'card')) {
        throw new HttpError(400, 'INVALID_COMPONENT_INPUT');
    }
    return { name, type: kind.legacy_type, unit, kind: kind.code };
}

function editQuantity(value: unknown) {
    return value === null ? null : integer(value, 0, maxComponentQuantity);
}

async function verifiedPhysicalProof(db: D1Database, definitionId: number, secret: unknown, assigning: boolean) {
    const [classification] = await classifyStoredComponents(db, [definitionId], { secret });
    if (classification.reason === 'EVIDENCE_UNAVAILABLE') throw new HttpError(503, 'EVIDENCE_UNAVAILABLE');
    const signature = classification.evidence.physicalSignature;
    if (!signature || !classification.canUseForInventory || (assigning && !classification.canAssignToSleeves)) {
        throw new HttpError(409, 'COMPONENT_INELIGIBLE');
    }
    return { signature };
}

async function writeOne(db: D1Database, statement: D1PreparedStatement) {
    const result = await statement.first<{ id: number }>();
    if (result) return result;
    if ((await db.prepare(`SELECT ${evidenceSize} AS total`).first<number>('total') ?? maxEvidenceRows + 1) > maxEvidenceRows) {
        throw new HttpError(503, 'EVIDENCE_UNAVAILABLE');
    }
    throw new HttpError(409, 'COMPONENT_STATE_CHANGED');
}

async function create(db: D1Database, secret: unknown, actor: string, keyValue: string | null, body: Record<string, unknown>) {
    fields(body, ['action', 'collectionId', 'name', 'type', 'unit', 'expected', 'confirmed']);
    const collectionId = integer(body.collectionId, 1);
    const { kind, ...attributes } = kindAttributes(body);
    const expected = body.expected === null ? null : integer(body.expected, 1, maxComponentQuantity);
    // Keep legacy create fingerprints replayable across the schema change.
    const data = { ...attributes, expected };
    const fingerprint = kind === data.type ? data : { ...data, kind };
    if (body.confirmed !== true || !keyValue || !/^[A-Za-z0-9_-]{8,128}$/.test(keyValue)) {
        throw new HttpError(400, 'COMPONENT_CONFIRMATION_REQUIRED');
    }
    const key = await physicalSigningKey(secret);
    if (!key) throw new HttpError(503, 'PHYSICAL_SIGNING_UNAVAILABLE');
    const collection = await db.prepare(`
        SELECT c.record_scope AS scope FROM v2_collection_items c
        LEFT JOIN v2_collection_management m ON m.collection_item_id = c.id
        WHERE c.id = ? AND m.archived_at IS NULL
    `).bind(collectionId).first<{ scope: string }>();
    if (!collection) throw new HttpError(404, 'COLLECTION_UNAVAILABLE');

    const token = await signPhysicalValue(key, JSON.stringify(['physical-create-key', actor, keyValue]));
    const digest = await signPhysicalValue(key, JSON.stringify(['physical-create-request', collectionId, collection.scope, fingerprint]));
    const signature = await signPhysicalValue(key, physicalSourceMessage(token, collectionId, collection.scope, actor, digest));
    const replay = async () => {
        const source = await db.prepare(`
            SELECT definition_id AS id, request_digest AS digest, signature FROM v2_physical_component_sources
            WHERE creation_token = ?
        `).bind(token).first<{ id: number; digest: string; signature: string }>();
        if (!source) return null;
        if (source.digest !== digest || source.signature !== signature) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT');
        return { id: source.id, replayed: true };
    };
    const existing = await replay();
    if (existing) return existing;
    if ((await db.prepare(`SELECT ${evidenceSize} AS total`).first<number>('total') ?? maxEvidenceRows) >= maxEvidenceRows) {
        throw new HttpError(503, 'EVIDENCE_UNAVAILABLE');
    }

    for (let attempt = 0; attempt < 2; attempt++) {
        const hasComplete = await db.prepare(`SELECT 1 FROM (${completeCopies}) LIMIT 1`).bind(collectionId).first();
        const snapshot = hasComplete ? await readBoxWrite(db, collectionId, secret) : null;
        const admission = snapshot
            ? 'EXISTS (SELECT 1 FROM d1_quantity_collection_generation WHERE collection_id = c.id AND CAST(generation AS TEXT) = ?)'
            : `NOT EXISTS (${completeCopies})`;
        const now = Math.floor(Date.now() / 1000);
        const statements = [
            db.prepare(`
                INSERT INTO v2_component_definitions
                    (collection_item_id, component_name, component_type, component_kind, expected_quantity, quantity_unit,
                     physical_creation_token, physical_revision)
                SELECT c.id, ?, ?, ?, ?, ?, ?, 1 FROM v2_collection_items c
                LEFT JOIN v2_collection_management m ON m.collection_item_id = c.id
                WHERE c.id = ? AND c.record_scope = ? AND m.archived_at IS NULL AND ${evidenceSize} < ?
                  AND ${admission}
                  AND NOT EXISTS (SELECT 1 FROM v2_physical_component_sources WHERE creation_token = ?)
                RETURNING id
            `).bind(data.name, data.type, kind, data.expected, data.unit, token, collectionId, collection.scope, maxEvidenceRows,
                snapshot?.generation ?? collectionId, token),
            db.prepare(`
                INSERT INTO v2_physical_component_sources
                    (definition_id, collection_item_id, record_scope, creation_token, actor, request_digest, signature)
                SELECT id, ?, ?, ?, ?, ?, ? FROM v2_component_definitions
                WHERE physical_creation_token = ? AND changes() = 1
            `).bind(collectionId, collection.scope, token, actor, digest, signature, token),
        ];
        if (snapshot) {
            // The new signed definition is an applicable, as-yet uncounted
            // component. Use the token from this batch to gate every decision.
            snapshot.input.definitionIds.push(-1);
            const guard = `changes() = 1 AND EXISTS (SELECT 1 FROM v2_physical_component_sources WHERE creation_token = ?)`;
            for (const box of evaluateBoxCompletion(snapshot.input)) {
                const prior = snapshot.current.get(box.copyId);
                if (prior?.status !== 'complete') continue;
                statements.push(...boxDecisionStatements(db, collectionId, box, prior, actor, now, guard, [token]));
            }
        }
        let inserted;
        try {
            inserted = await executeBoxBatch(db, statements);
        } catch (error) {
            const concurrent = await replay();
            if (concurrent) return concurrent;
            throw error;
        }
        const saved = inserted[0].results[0] as { id: number } | undefined;
        if (saved) return { id: saved.id, replayed: false };
        const concurrent = await replay();
        if (concurrent) return concurrent;
        if ((await db.prepare(`SELECT ${evidenceSize} AS total`).first<number>('total') ?? maxEvidenceRows) >= maxEvidenceRows) {
            throw new HttpError(503, 'EVIDENCE_UNAVAILABLE');
        }
        const active = await db.prepare(`
            SELECT 1 FROM v2_collection_items c LEFT JOIN v2_collection_management m ON m.collection_item_id = c.id
            WHERE c.id = ? AND c.record_scope = ? AND m.archived_at IS NULL
        `).bind(collectionId, collection.scope).first();
        if (!active) throw new HttpError(409, 'COMPONENT_STATE_CHANGED');
    }
    throw new HttpError(409, 'BOX_STATE_BUSY');
}
async function count(db: D1Database, secret: unknown, actor: string, key: string | null,
    body: Record<string, unknown>, definitionId: number, definitionRevision: number) {
    const copyId = integer(body.copyId, 1);
    const revision = integer(body.revision, 0, Number.MAX_SAFE_INTEGER - 1);
    const actual = integer(body.actual, 0, maxComponentQuantity);
    const countedOn = body.countedOn;
    if (!isCountDate(countedOn)) throw new HttpError(400, 'INVALID_COUNT_DATE');
    if (!key || !/^[A-Za-z0-9_-]{8,128}$/.test(key)) throw new HttpError(400, 'COUNT_REQUEST_KEY_REQUIRED');
    const fingerprint = new TextEncoder().encode(JSON.stringify([
        actor, 'count', definitionId, definitionRevision, copyId, revision, actual, countedOn,
    ]));
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', fingerprint)),
        value => value.toString(16).padStart(2, '0')).join('');
    const replay = async () => {
        const event = await db.prepare(`SELECT k.id, e.counted_on AS countedOn, e.request_hash AS hash
            FROM v2_count_events e LEFT JOIN v2_copy_components k
            ON k.owned_copy_id = e.copy_id AND k.component_definition_id = e.definition_id
            WHERE e.request_key = ?`).bind(key).first<{ id: number | null; countedOn: string; hash: string }>();
        if (!event) return null;
        if (event.hash !== hash) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT');
        if (event.id === null) throw new Error('Committed count row unavailable');
        return { id: event.id, countedOn: event.countedOn, replayed: true as const };
    };
    const existing = await replay();
    if (existing) return existing;
    const collectionId = await db.prepare('SELECT collection_item_id FROM v2_component_definitions WHERE id = ?')
        .bind(definitionId).first<number>('collection_item_id');
    if (!collectionId) throw new HttpError(409, 'COMPONENT_INELIGIBLE');

    for (let attempt = 0; attempt < 2; attempt++) {
        const snapshot = await readBoxWrite(db, collectionId, secret, copyId);
        const classification = snapshot.classes.find(item => item.definitionId === definitionId);
        const signature = classification?.evidence.physicalSignature;
        if (!signature || !classification?.canUseForInventory) throw new HttpError(409, 'COMPONENT_INELIGIBLE');
        const copy = snapshot.input.copies[0];
        if (!copy) throw new HttpError(409, 'COMPONENT_STATE_CHANGED');
        copy.counts = copy.counts.filter(count => count.definitionId !== definitionId);
        copy.counts.push({ definitionId, actual, countedOn, counted: true });
        const box = evaluatedBox(snapshot.input);
        const prior = snapshot.current.get(copyId);
        const decision = predictBox(box, prior);
        const now = Math.floor(Date.now() / 1000);
        const target = `FROM v2_physical_component_candidates p
            JOIN v2_owned_copies c ON c.id = ? AND c.collection_item_id = p.collection_item_id
            LEFT JOIN v2_copy_components k ON k.owned_copy_id = c.id AND k.component_definition_id = p.id
            JOIN d1_quantity_collection_generation g ON g.collection_id = p.collection_item_id
            WHERE p.id = ? AND p.physical_revision = ? AND p.signature = ?
              AND c.inventory_status = 'in_collection' AND c.seal_status <> 'sealed'
              AND COALESCE(k.count_revision, 0) = ?
              AND NOT EXISTS (SELECT 1 FROM v2_component_applicability_current a
                WHERE a.collection_id = p.collection_item_id AND a.copy_id = c.id
                  AND a.definition_id = p.id AND a.not_applicable = 1)`;
        const args = [copyId, definitionId, definitionRevision, signature, revision];
        // Sequence and before-values come from the admitted write snapshot.
        const event = db.prepare(`INSERT INTO v2_count_events
            (copy_id, definition_id, collection_id, seq, count_revision, actual, counted_on, occurred_at,
             before_exists, before_actual, before_counted_on, before_status, before_revision, expected,
             definition_revision, source, actor, request_key, request_hash, transition_seq)
            SELECT c.id, p.id, p.collection_item_id,
                1 + COALESCE((SELECT MAX(seq) FROM v2_count_events WHERE copy_id = c.id), 0),
                ? + 1, ?, ?, ?, k.id IS NOT NULL, k.actual_quantity, k.counted_on,
                k.inspection_status, k.count_revision, (SELECT expected_quantity FROM v2_component_definitions WHERE id = p.id),
                p.physical_revision, 'manual', ?, ?, ?, ?
            ${target} AND CAST(g.generation AS TEXT) = ? AND ${evidenceSize} <= ?
              AND NOT EXISTS (SELECT 1 FROM v2_count_events WHERE request_key = ?)
            RETURNING seq`).bind(
            revision, actual, countedOn, now, actor, key, hash, decision.kind ? decision.seq : null,
            ...args, snapshot.generation, maxEvidenceRows, key);
        // The old key is excluded by statement 1. changes() pins these writes to
        // this batch, even when a concurrent request already claimed the key.
        const upsert = db.prepare(`INSERT INTO v2_copy_components
            (owned_copy_id, component_definition_id, actual_quantity, inspection_status,
             last_checked_at, count_revision, counted_on)
            SELECT copy_id, definition_id, actual, 'checked', datetime(occurred_at, 'unixepoch'),
                count_revision, counted_on FROM v2_count_events WHERE request_key = ? AND changes() = 1
            ON CONFLICT(owned_copy_id, component_definition_id) DO UPDATE SET
                actual_quantity = excluded.actual_quantity, inspection_status = excluded.inspection_status,
                last_checked_at = excluded.last_checked_at, count_revision = excluded.count_revision,
                counted_on = excluded.counted_on
            RETURNING id`).bind(key);
        const guard = 'changes() = 1 AND EXISTS (SELECT 1 FROM v2_count_events WHERE request_key = ?)';
        let batch;
        try {
            batch = await executeBoxBatch(db, [event, upsert,
                ...boxDecisionStatements(db, collectionId, box, prior, actor, now, guard, [key])]);
        } catch (error) {
            if (String(error).includes('COUNT_DATE_INVALID')) throw new HttpError(400, 'INVALID_COUNT_DATE');
            if (String(error).includes('UNIQUE constraint failed: v2_count_events.request_key')) {
                const concurrent = await replay();
                if (concurrent) return concurrent;
            }
            throw error;
        }
        const saved = batch[1].results[0] as { id: number } | undefined;
        if (batch[0].results.length && !saved) throw new Error('Committed count row unavailable');
        if (saved) return { ...saved, countedOn, replayed: false as const, box: {
            status: box.status, confirmedAt: decision.kind === 'achieved' ? now : decision.confirmedAt,
        } };
        const concurrent = await replay();
        if (concurrent) return concurrent;
        if ((await db.prepare(`SELECT ${evidenceSize} AS total`).first<number>('total') ?? maxEvidenceRows + 1) > maxEvidenceRows) {
            throw new HttpError(503, 'EVIDENCE_UNAVAILABLE');
        }
        if (await db.prepare(`SELECT 1 FROM v2_component_applicability_current
            WHERE copy_id = ? AND definition_id = ? AND not_applicable = 1`).bind(copyId, definitionId).first()) {
            throw new HttpError(409, 'COMPONENT_NOT_APPLICABLE');
        }
        const concurrentState = await db.prepare(`SELECT CAST(g.generation AS TEXT) AS generation ${target}`)
            .bind(...args).first<string>('generation');
        if (!concurrentState || concurrentState === snapshot.generation) throw new HttpError(409, 'COMPONENT_STATE_CHANGED');
    }
    throw new HttpError(409, 'BOX_STATE_BUSY');
}
type StandardComponentWrite = (Awaited<ReturnType<typeof create>> | Awaited<ReturnType<typeof writeOne>> | Awaited<ReturnType<typeof count>>)
    & { outcome?: never };
type QuantityComponentWrite = Awaited<ReturnType<typeof previewSharedQuantity>>
    | Awaited<ReturnType<typeof commitSharedQuantity>>;

export function writePhysicalComponent(
    db: D1Database, secret: unknown, actor: string, key: string | null,
    body: Record<string, unknown> & { action: 'create' | 'edit' | 'count' | 'assign' },
): Promise<StandardComponentWrite>;
export function writePhysicalComponent(
    db: D1Database, secret: unknown, actor: string, key: string | null, body: Record<string, unknown>,
): Promise<StandardComponentWrite | QuantityComponentWrite | Awaited<ReturnType<typeof changeComponentApplicability>>>;
export async function writePhysicalComponent(
    db: D1Database, secret: unknown, actor: string, key: string | null, body: Record<string, unknown>,
) {
    if (body.action === 'create') return create(db, secret, actor, key, body);
    const action = body.action;
    if (action === 'quantity-preview' || action === 'quantity-commit' || action === 'quantity-status') {
        const preview = action === 'quantity-preview';
        fields(body, ['action', 'definitionId', 'definitionRevision', 'previousExpected', 'expected', 'name', 'type', 'unit', 'reason',
            ...(preview ? [] : ['baseline', 'previewToken'])]);
        const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
        const edit = { ...editAttributes(body), reason, definitionId: integer(body.definitionId, 1),
            beforeRevision: integer(body.definitionRevision, 1, Number.MAX_SAFE_INTEGER - 1),
            beforeQuantity: editQuantity(body.previousExpected), afterQuantity: editQuantity(body.expected) };
        if (!reason || reason.length > 1000 || edit.beforeQuantity === edit.afterQuantity) {
            throw new HttpError(400, 'D1_INVALID_QUANTITY_EDIT');
        }
        if (preview) {
            if (key !== null) throw new HttpError(400, 'INVALID_COMPONENT_INPUT');
            const { signature } = await verifiedPhysicalProof(db, edit.definitionId, secret, false);
            return previewSharedQuantity(db, secret, actor, edit, signature);
        }
        if (!key || !/^q1\.[0-9a-f]{32}\.[0-9a-f]{64}$/.test(key)) throw new HttpError(400, 'D1_OPERATION_ID_REQUIRED');
        if (typeof body.previewToken !== 'string') throw new HttpError(400, 'D1_PREVIEW_TOKEN_REQUIRED');
        const baseline = parseQuantityBaseline(body.baseline);
        try {
            if (await currentQuantityEpoch(db) !== baseline.databaseEpoch) {
                return { operationId: key, outcome: 'NOT_COMMITTED' as const, code: 'D1_PREVIEW_INVALID' };
            }
        } catch (error) {
            logQuantityError('epoch', key, error);
            return recoverQuantityResult(db, actor, key, await quantityFingerprint(actor, edit, baseline));
        }
        const execute = action === 'quantity-commit' ? commitSharedQuantity : confirmedQuantityOperationStatus;
        return execute(db, actor, key, edit, baseline,
            () => verifyQuantityPreview(secret, actor, key, edit, baseline, body.previewToken));
    }
    if (action === 'applicability') {
        fields(body, ['action', 'definitionId', 'definitionRevision', 'copyId', 'revision', 'next']);
        const definitionId = integer(body.definitionId, 1);
        const definitionRevision = integer(body.definitionRevision, 1);
        const copyId = integer(body.copyId, 1);
        const revision = integer(body.revision, 0, Number.MAX_SAFE_INTEGER - 1);
        const next = body.next;
        if (next !== 'applicable' && next !== 'not_applicable') throw new HttpError(400, 'INVALID_COMPONENT_INPUT');
        const collectionId = await db.prepare('SELECT collection_item_id FROM v2_component_definitions WHERE id = ?')
            .bind(definitionId).first<number>('collection_item_id');
        if (!collectionId) throw new HttpError(409, 'COMPONENT_INELIGIBLE');
        for (let attempt = 0; attempt < 2; attempt++) {
            const snapshot = await readBoxWrite(db, collectionId, secret, copyId);
            const classification = snapshot.classes.find(item => item.definitionId === definitionId);
            const signature = classification?.evidence.physicalSignature;
            if (!classification?.canUseForInventory || !signature) throw new HttpError(409, 'COMPONENT_INELIGIBLE');
            const copy = snapshot.input.copies[0];
            if (!copy) throw new HttpError(409, 'COMPONENT_STATE_CHANGED');
            copy.excluded = copy.excluded.filter(id => id !== definitionId);
            if (next === 'not_applicable') copy.excluded.push(definitionId);
            const box = evaluatedBox(snapshot.input);
            const prior = snapshot.current.get(copyId);
            const now = Math.floor(Date.now() / 1000);
            const guard = `changes() = 1 AND EXISTS (SELECT 1 FROM v2_component_applicability_events
                WHERE copy_id = ? AND definition_id = ? AND revision = ?)`;
            try {
                const saved = await changeComponentApplicability(db, { collectionId, copyId, definitionId, definitionRevision,
                    signature, revision, next, actor }, { generation: snapshot.generation,
                    statements: boxDecisionStatements(db, collectionId, box, prior, actor, now, guard, [copyId, definitionId, revision + 1]),
                });
                const decision = predictBox(box, prior);
                return { ...saved, box: { status: box.status, confirmedAt: decision.kind === 'achieved' ? now : decision.confirmedAt } };
            } catch (error) {
                if (error instanceof Error && error.message === 'BOX_APPLICABILITY_RETRY') continue;
                if (/APPLICABILITY_(STATE_CHANGED|GENERATION_CHANGED|TARGET_INVALID)/.test(String(error))) {
                    throw new HttpError(409, 'COMPONENT_STATE_CHANGED');
                }
                if (String(error).includes('APPLICABILITY_CHANGE_INVALID')) throw new HttpError(400, 'INVALID_COMPONENT_INPUT');
                throw error;
            }
        }
        throw new HttpError(409, 'BOX_STATE_BUSY');
    }
    if (action !== 'edit' && action !== 'count' && action !== 'assign') throw new HttpError(400, 'INVALID_COMPONENT_ACTION');
    const common = ['action', 'definitionId', 'definitionRevision'];
    fields(body, [...common, ...(action === 'edit' ? ['name', 'type', 'unit', 'expected', 'previousExpected', 'reason', 'kindChanged']
        : action === 'count' ? ['copyId', 'revision', 'actual', 'countedOn'] : ['requirementId', 'revision'])]);
    const definitionId = integer(body.definitionId, 1);
    const definitionRevision = integer(body.definitionRevision, 1);
    if (action === 'count') return count(db, secret, actor, key, body, definitionId, definitionRevision);
    const edit = action === 'edit' ? kindAttributes(body) : null;
    if (edit && Object.hasOwn(body, 'kindChanged') && typeof body.kindChanged !== 'boolean') {
        throw new HttpError(400, 'INVALID_COMPONENT_INPUT');
    }
    const hasExpected = edit !== null && Object.hasOwn(body, 'expected');
    const hasPrior = edit !== null && Object.hasOwn(body, 'previousExpected');
    const expected = hasExpected ? editQuantity(body.expected) : null;
    const prior = hasPrior ? editQuantity(body.previousExpected) : null;
    if (hasPrior && !hasExpected) throw new HttpError(400, 'INVALID_COMPONENT_INPUT');

    if (edit && hasPrior && expected !== prior) {
        // Only an authenticated R12 confirmation may open quantity writes.
        throw new HttpError(409, 'D1_QUANTITY_PREVIEW_REQUIRED');
    }
    if (edit && key?.startsWith('q1.')) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT');

    const { signature } = await verifiedPhysicalProof(db, definitionId, secret, action === 'assign');

    // Pin the verified proof and definition revision, and recheck structural eligibility and the global
    // evidence limit inside the mutation. Source and token are immutable; concurrent archive or map wins.
    const candidate = `SELECT p.* FROM v2_physical_component_candidates p
        WHERE p.id = ? AND p.physical_revision = ? AND p.signature = ? AND ${evidenceSize} <= ?`;
    const proof = [definitionId, definitionRevision, signature, maxEvidenceRows];
    if (edit) {
        const current = await db.prepare(`
            SELECT d.expected_quantity AS expected, d.component_type AS type, d.component_kind AS kind FROM v2_component_definitions d
            WHERE d.id IN (SELECT id FROM (${candidate}))
        `).bind(...proof).first<{ expected: number | null; type: string; kind: string | null }>();
        if (!current) throw new HttpError(409, 'COMPONENT_STATE_CHANGED');
        if (hasExpected && expected !== current.expected) {
            throw new HttpError(hasPrior ? 409 : 400, hasPrior ? 'COMPONENT_STATE_CHANGED' : 'D1_PREVIOUS_QUANTITY_REQUIRED');
        }
        // Only an explicit kind change writes the fine kind (§8.3). Without kindChanged, an older caller
        // sending the coarse code (e.g. 'other' for a playmat) keeps the existing fine kind below.
        // With kindChanged, choosing a kind whose code equals the coarse type (playmat → other,
        // meeple → token) is a real change and must be written, not silently ignored.
        const writeKind = body.kindChanged === true;
        if (!writeKind && current.kind !== null && edit.type !== current.type) {
            // An older caller cannot replace a populated kind without an explicit change.
            // Preserve the existing conflict response for already-used definitions.
            const used = await db.prepare(`
                SELECT EXISTS (
                    SELECT 1 FROM v2_copy_components WHERE component_definition_id = ?
                    UNION ALL
                    SELECT 1 FROM v2_sleeve_requirements WHERE component_definition_id = ?
                ) AS used
            `).bind(definitionId, definitionId).first<number>('used');
            if (used) throw new HttpError(409, 'PHYSICAL_TYPE_IN_USE');
            throw new HttpError(400, 'INVALID_COMPONENT_INPUT');
        }
        const type = writeKind || current.kind === null ? edit.type : current.type;
        if (type === 'card' && edit.unit !== 'card') throw new HttpError(400, 'INVALID_COMPONENT_INPUT');
        return writeOne(db, db.prepare(`
            UPDATE v2_component_definitions
            SET component_name = ?, component_type = ?, quantity_unit = ?,
                ${writeKind ? 'component_kind = ?,' : ''}
                physical_revision = physical_revision + 1, updated_at = CURRENT_TIMESTAMP
            WHERE id IN (SELECT id FROM (${candidate})) AND expected_quantity IS ?
            RETURNING id
        `).bind(edit.name, type, edit.unit, ...(writeKind ? [edit.kind] : []), ...proof, current.expected));
    }

    const revision = integer(body.revision, 0);
    const requirementId = integer(body.requirementId, 1);
    return writeOne(db, db.prepare(`
        UPDATE v2_sleeve_requirements
        SET component_definition_id = ?, assignment_status = 'confirmed', updated_at = CURRENT_TIMESTAMP,
            assignment_revision = assignment_revision + 1
        WHERE id = ? AND assignment_revision = ? AND component_definition_id IS NULL
          AND EXISTS (SELECT 1 FROM (${candidate}) p
              WHERE p.collection_item_id = v2_sleeve_requirements.collection_item_id
                AND p.component_type = 'card' AND p.quantity_unit = 'card'
                AND (v2_sleeve_requirements.owned_copy_id IS NULL OR EXISTS (
                    SELECT 1 FROM v2_owned_copies c WHERE c.id = v2_sleeve_requirements.owned_copy_id
                    AND c.collection_item_id = p.collection_item_id)))
        RETURNING id
    `).bind(definitionId, requirementId, revision, ...proof));
}
