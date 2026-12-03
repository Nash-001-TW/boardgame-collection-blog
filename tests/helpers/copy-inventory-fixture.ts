export function fixtureInventoryStatements(db: D1Database, copyId: number, to: 'loaned' | 'sold') {
    return [
        db.prepare(`INSERT INTO v2_copy_inventory_events
            (copy_id, collection_id, seq, from_status, to_status, occurred_on, recorded_at, actor, request_key, request_hash)
            SELECT id, collection_item_id, inventory_revision + 1, inventory_status, ?,
                '2026-11-01', 0, 'fixture', ?, 'fixture' FROM v2_owned_copies WHERE id = ?`)
            .bind(to, crypto.randomUUID(), copyId),
        db.prepare(`UPDATE v2_owned_copies SET inventory_status = ?, inventory_revision = inventory_revision + 1
            WHERE id = ?`).bind(to, copyId),
    ];
}
