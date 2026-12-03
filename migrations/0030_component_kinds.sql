CREATE TABLE v2_component_kinds (
    code TEXT NOT NULL PRIMARY KEY,
    name_zh TEXT NOT NULL,
    name_en TEXT NOT NULL,
    default_unit TEXT NOT NULL CHECK (default_unit IN ('piece','card','tile','die','sheet','box','pack','set','other')),
    sort_order INTEGER NOT NULL,
    legacy_type TEXT NOT NULL CHECK (legacy_type IN ('card','tile','token','miniature','die','board','booklet','sheet','insert','other')),
    is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1))
);

INSERT INTO v2_component_kinds (code, name_zh, name_en, default_unit, sort_order, legacy_type, is_active)
VALUES
    ('rulebook', '說明書／劇本冊', 'Rulebook / Scenario Book', 'piece', 10, 'booklet', 1),
    ('card', '卡牌', 'Cards', 'card', 20, 'card', 1),
    ('token', '標記', 'Tokens', 'piece', 30, 'token', 1),
    ('tile', '板塊', 'Tiles', 'tile', 40, 'tile', 1),
    ('board', '圖板', 'Boards', 'piece', 50, 'board', 1),
    ('die', '骰子', 'Dice', 'die', 60, 'die', 1),
    ('meeple', '棋子／米寶', 'Meeples / Pawns', 'piece', 70, 'token', 1),
    ('miniature', '模型', 'Miniatures', 'piece', 80, 'miniature', 1),
    ('score_pad', '計分紙／紀錄本', 'Score Pads / Sheets', 'sheet', 90, 'sheet', 1),
    ('reference_sheet', '紙張／參考表', 'Sheets / Reference Cards', 'card', 100, 'sheet', 1),
    ('currency', '籌碼／金屬幣／紙幣', 'Chips / Metal Coins / Paper Money', 'piece', 110, 'other', 1),
    ('player_screen', '擋板', 'Player Screens', 'piece', 120, 'other', 1),
    ('standee', '立牌', 'Standees', 'piece', 130, 'other', 1),
    ('base', '底座', 'Bases', 'piece', 140, 'other', 1),
    ('base_ring', '底座環', 'Colored Base Rings', 'piece', 150, 'other', 1),
    ('draw_bag', '抽袋', 'Draw Bags', 'piece', 160, 'other', 1),
    ('dial', '齒輪與轉輪', 'Dials / Rondels', 'piece', 170, 'other', 1),
    ('spinner', '轉盤', 'Spinners', 'piece', 180, 'other', 1),
    ('timer', '砂漏／計時器', 'Sand Timers', 'piece', 190, 'other', 1),
    ('playmat', '遊戲墊', 'Playmats', 'card', 200, 'other', 1),
    ('terrain', '立體建築／地形', '3D Terrain / Buildings', 'piece', 210, 'other', 1),
    ('electronic', '電子裝置／App 載具', 'Electronic Modules', 'piece', 220, 'other', 1),
    ('storage', '收納盒', 'Storage Box', 'box', 230, 'other', 1),
    ('insert', '收納內襯', 'Inserts / Organizers', 'piece', 240, 'insert', 1),
    ('exclusive', '專屬配件', 'Exclusive Accessories', 'piece', 250, 'other', 1),
    ('other', '其他', 'Other', 'piece', 9990, 'other', 1);

CREATE TRIGGER v2_component_kinds_protect_delete
BEFORE DELETE ON v2_component_kinds
BEGIN
    SELECT RAISE(ABORT, 'COMPONENT_KIND_IMMUTABLE');
END;

CREATE TRIGGER v2_component_kinds_protect_identity
BEFORE UPDATE OF code, legacy_type ON v2_component_kinds
BEGIN
    SELECT RAISE(ABORT, 'COMPONENT_KIND_IMMUTABLE');
END;

-- SQLite REPLACE can delete a conflicting row without firing its DELETE trigger.
CREATE TRIGGER v2_component_kinds_protect_replace
BEFORE INSERT ON v2_component_kinds
WHEN EXISTS (SELECT 1 FROM v2_component_kinds WHERE code = NEW.code)
BEGIN
    SELECT RAISE(ABORT, 'COMPONENT_KIND_IMMUTABLE');
END;

ALTER TABLE v2_component_definitions ADD COLUMN component_type_next TEXT NOT NULL DEFAULT 'other';

UPDATE v2_component_definitions SET component_type_next = CASE component_type WHEN 'booklet' THEN 'rulebook' WHEN 'sheet' THEN 'score_pad' ELSE component_type END;

DROP TRIGGER v2_physical_definition_used_type;

DROP TRIGGER d1_quantity_definition_guard;

DROP TRIGGER d1_quantity_apply;

DROP TRIGGER d1_quantity_change_admission;

DROP TRIGGER v2_component_applicability_event_admit;

DROP VIEW d1_quantity_admission;

DROP VIEW v2_physical_component_candidates;

ALTER TABLE v2_component_definitions DROP COLUMN component_type;

ALTER TABLE v2_component_definitions RENAME COLUMN component_type_next TO component_type;

CREATE VIEW v2_physical_component_candidates AS
SELECT d.id, d.collection_item_id, d.component_type, d.quantity_unit, d.physical_revision,
       c.record_scope, s.signature
FROM v2_component_definitions d
JOIN v2_collection_items c ON c.id = d.collection_item_id
JOIN v2_physical_component_sources s ON s.definition_id = d.id
    AND s.collection_item_id = d.collection_item_id AND s.creation_token = d.physical_creation_token
    AND s.record_scope = c.record_scope
LEFT JOIN v2_collection_management m ON m.collection_item_id = c.id
WHERE d.notes IS NULL AND m.archived_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM v2_legacy_id_map
    WHERE target_table = 'v2_component_definitions' AND target_id = d.id
  );

CREATE VIEW d1_quantity_admission AS
SELECT p.*, (
    (SELECT COUNT(*) FROM v2_component_definitions) +
    (SELECT COUNT(*) FROM collection_components) +
    (SELECT COUNT(*) FROM collection_items) +
    (SELECT COUNT(*) FROM v2_collection_items) +
    (SELECT COUNT(*) FROM v2_legacy_id_map
      WHERE (legacy_table = 'collection_components' AND target_table = 'v2_component_definitions')
         OR (legacy_table = 'collection_items' AND target_table = 'v2_collection_items'))
) AS classification_rows,
CASE WHEN (
  -- Check a lower bound first so even many oversized legacy strings are never
  -- JSON-escaped into a large intermediate array.
  SELECT COUNT(*) <= 200 AND COALESCE(SUM(raw_bytes), 0) <= 262144
  FROM (SELECT raw_bytes FROM d1_quantity_copy_evidence e
        WHERE e.definition_id = p.id ORDER BY e.copy_id LIMIT 201)
) THEN (
  WITH bounded_items AS MATERIALIZED (
    SELECT copy_id, item FROM d1_quantity_copy_evidence e
    WHERE e.definition_id = p.id ORDER BY e.copy_id LIMIT 201
  )
  SELECT CASE
    WHEN COUNT(*) > 200 OR COUNT(item) <> COUNT(*)
      OR 2 + MAX(COUNT(*) - 1, 0) + COALESCE(SUM(length(CAST(item AS BLOB))), 0) > 262144
    THEN NULL
    ELSE (SELECT json_group_array(json(item))
          FROM (SELECT item FROM bounded_items ORDER BY copy_id))
  END FROM bounded_items
) END AS evidence_items
FROM v2_physical_component_candidates p;

CREATE TRIGGER v2_physical_definition_used_type
BEFORE UPDATE OF component_type, quantity_unit ON v2_component_definitions
WHEN OLD.physical_creation_token IS NOT NULL
 AND ((SELECT legacy_type FROM v2_component_kinds WHERE code = NEW.component_type)
        IS NOT (SELECT legacy_type FROM v2_component_kinds WHERE code = OLD.component_type)
      OR NEW.quantity_unit IS NOT OLD.quantity_unit)
 AND (EXISTS (SELECT 1 FROM v2_copy_components WHERE component_definition_id = OLD.id)
   OR EXISTS (SELECT 1 FROM v2_sleeve_requirements WHERE component_definition_id = OLD.id))
BEGIN SELECT RAISE(ABORT, 'PHYSICAL_TYPE_IN_USE'); END;

CREATE TRIGGER d1_quantity_definition_guard
BEFORE UPDATE OF expected_quantity, physical_revision, last_quantity_operation_id ON v2_component_definitions
BEGIN
    SELECT RAISE(ABORT, 'D1_REVISION_REGRESSION') WHERE NEW.physical_revision < OLD.physical_revision;
    SELECT RAISE(ABORT, 'D1_MARKER_WITHOUT_CHANGE')
      WHERE NEW.expected_quantity IS OLD.expected_quantity
        AND NEW.last_quantity_operation_id IS NOT OLD.last_quantity_operation_id;
    SELECT RAISE(ABORT, 'D1_CURRENT_OPERATION_REQUIRED')
      WHERE NEW.expected_quantity IS NOT OLD.expected_quantity AND (
        NEW.last_quantity_operation_id IS OLD.last_quantity_operation_id OR NOT EXISTS (
          SELECT 1 FROM d1_quantity_changes h
          JOIN d1_quantity_collection_generation g ON g.collection_id = h.collection_id
          WHERE h.operation_id = NEW.last_quantity_operation_id AND h.definition_id = OLD.id
            AND g.generation = h.before_generation AND h.collection_id = OLD.collection_item_id AND h.before_revision = OLD.physical_revision
            AND h.after_revision = NEW.physical_revision AND NEW.physical_revision = OLD.physical_revision + 1
            AND h.before_quantity IS OLD.expected_quantity AND h.after_quantity IS NEW.expected_quantity
            AND h.name = NEW.component_name AND h.component_type = NEW.component_type AND h.unit = NEW.quantity_unit
        )
      );
END;

CREATE TRIGGER d1_quantity_apply AFTER INSERT ON d1_quantity_changes
BEGIN
    UPDATE v2_component_definitions
       SET expected_quantity = NEW.after_quantity, physical_revision = NEW.after_revision,
           last_quantity_operation_id = NEW.operation_id, updated_at = datetime(NEW.committed_at, 'unixepoch'),
           component_name = NEW.name, component_type = NEW.component_type, quantity_unit = NEW.unit
     WHERE id = NEW.definition_id AND physical_revision = NEW.before_revision
       AND expected_quantity IS NEW.before_quantity;
    SELECT RAISE(ABORT, 'D1_EXPECTED_ONE_DEFINITION_UPDATE') WHERE changes() <> 1;
END;

CREATE TRIGGER d1_quantity_change_admission BEFORE INSERT ON d1_quantity_changes
BEGIN
    SELECT RAISE(ABORT, 'D1_HISTORY_EXISTS') WHERE EXISTS (
        SELECT 1 FROM d1_quantity_changes h WHERE h.operation_id = NEW.operation_id
        OR (h.definition_id = NEW.definition_id AND h.after_revision = NEW.after_revision)
    );
    SELECT RAISE(ABORT, 'D1_QUANTITY_STATE_CHANGED') WHERE NOT EXISTS (
        SELECT 1 FROM d1_quantity_admission p
        JOIN v2_component_definitions d ON d.id = p.id
        JOIN d1_quantity_collection_generation g ON g.collection_id = p.collection_item_id
        WHERE p.id = NEW.definition_id AND p.collection_item_id = NEW.collection_id
          AND p.record_scope = NEW.record_scope AND p.signature = NEW.source_signature
          AND p.classification_rows <= 10000 AND g.generation = NEW.before_generation
          AND p.physical_revision = NEW.before_revision AND d.expected_quantity IS NEW.before_quantity
          AND p.evidence_items IS NOT NULL
          AND NEW.evidence_json = json_object('version', 1, 'rule', 'expected-minus-checked-v1',
              'oldExpected', NEW.before_quantity, 'newExpected', NEW.after_quantity, 'items', json(p.evidence_items))
    );
END;

CREATE TRIGGER v2_component_applicability_event_admit
BEFORE INSERT ON v2_component_applicability_events
BEGIN
    SELECT RAISE(ABORT, 'APPLICABILITY_INITIAL_DISABLED') WHERE NEW.origin = 'initial';
    SELECT RAISE(ABORT, 'APPLICABILITY_TARGET_INVALID') WHERE NOT EXISTS (
        SELECT 1 FROM v2_owned_copies c
        JOIN v2_component_definitions d ON d.collection_item_id = c.collection_item_id
        JOIN v2_physical_component_candidates p ON p.id = d.id
        WHERE c.id = NEW.copy_id AND d.id = NEW.definition_id
          AND c.collection_item_id = NEW.collection_id
    );
    SELECT RAISE(ABORT, 'APPLICABILITY_GENERATION_CHANGED') WHERE NOT EXISTS (
        SELECT 1 FROM d1_quantity_collection_generation
        WHERE collection_id = NEW.collection_id AND generation = NEW.before_generation
    );
    -- This also rejects INSERT OR REPLACE against any existing event revision.
    SELECT RAISE(ABORT, 'APPLICABILITY_STATE_CHANGED')
      WHERE NEW.revision IS NOT 1 + COALESCE((
        SELECT revision FROM v2_component_applicability_current
        WHERE copy_id = NEW.copy_id AND definition_id = NEW.definition_id
    ), 0) OR NEW.before_not_applicable IS NOT COALESCE((
        SELECT not_applicable FROM v2_component_applicability_current
        WHERE copy_id = NEW.copy_id AND definition_id = NEW.definition_id
    ), 0);
    -- ABORT also rolls back earlier rows of an INSERT OR IGNORE statement.
    SELECT RAISE(ABORT, 'APPLICABILITY_CHANGE_INVALID')
    WHERE NEW.after_not_applicable IS NULL OR NEW.after_not_applicable NOT IN (0, 1)
       OR NEW.before_not_applicable = NEW.after_not_applicable
       OR NEW.actor IS NULL OR length(trim(NEW.actor)) NOT BETWEEN 1 AND 320
       OR NEW.origin IS NOT 'change' OR typeof(NEW.occurred_at) <> 'integer';
END;

CREATE TRIGGER v2_component_type_known_insert BEFORE INSERT ON v2_component_definitions WHEN NOT EXISTS (SELECT 1 FROM v2_component_kinds WHERE code = NEW.component_type)
BEGIN SELECT RAISE(ABORT, 'COMPONENT_TYPE_UNKNOWN'); END;

CREATE TRIGGER v2_component_type_known_update BEFORE UPDATE OF component_type ON v2_component_definitions WHEN NOT EXISTS (SELECT 1 FROM v2_component_kinds WHERE code = NEW.component_type)
BEGIN SELECT RAISE(ABORT, 'COMPONENT_TYPE_UNKNOWN'); END;
