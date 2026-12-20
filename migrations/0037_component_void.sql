-- COMPONENT-VOID: an admin can void a physical component that was entered by mistake, and restore it later.
-- Definitions still cannot be deleted or moved (0017). Counts, photos, applicability and every history row stay.
-- Deploy this before the code that reads voided_at; code that does not know the column keeps working.
ALTER TABLE v2_component_definitions ADD COLUMN voided_at INTEGER;

-- revision is the definition's physical_revision after the event, so one definition revision has at most one event.
CREATE TABLE v2_component_void_events (
    definition_id INTEGER NOT NULL REFERENCES v2_component_definitions(id) ON DELETE RESTRICT,
    collection_id INTEGER NOT NULL REFERENCES v2_collection_items(id) ON DELETE RESTRICT,
    revision INTEGER NOT NULL CHECK (revision >= 2),
    kind TEXT NOT NULL CHECK (kind IN ('void', 'restore')),
    reason TEXT CHECK (reason IS NULL OR length(trim(reason)) BETWEEN 1 AND 500),
    actor TEXT NOT NULL CHECK (length(trim(actor)) BETWEEN 1 AND 320),
    occurred_at INTEGER NOT NULL,
    PRIMARY KEY (definition_id, revision)
) STRICT, WITHOUT ROWID;

-- Every guarded write (counts, applicability, quantity corrections, sleeve links) admits components through
-- this view, so voided components are refused in one place.
DROP VIEW v2_physical_component_candidates;
CREATE VIEW v2_physical_component_candidates AS
SELECT d.id, d.collection_item_id, d.component_type, d.quantity_unit, d.physical_revision,
       c.record_scope, s.signature
FROM v2_component_definitions d
JOIN v2_collection_items c ON c.id = d.collection_item_id
JOIN v2_physical_component_sources s ON s.definition_id = d.id
    AND s.collection_item_id = d.collection_item_id AND s.creation_token = d.physical_creation_token
    AND s.record_scope = c.record_scope
LEFT JOIN v2_collection_management m ON m.collection_item_id = c.id
WHERE d.notes IS NULL AND d.voided_at IS NULL AND m.archived_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM v2_legacy_id_map
    WHERE target_table = 'v2_component_definitions' AND target_id = d.id
  );

CREATE TRIGGER v2_component_void_events_insert
BEFORE INSERT ON v2_component_void_events
BEGIN
    SELECT RAISE(ABORT, 'COMPONENT_VOID_STATE_CHANGED') WHERE NOT EXISTS (
        SELECT 1 FROM v2_component_definitions d
        LEFT JOIN v2_collection_management m ON m.collection_item_id = d.collection_item_id
        WHERE d.id = NEW.definition_id AND d.collection_item_id = NEW.collection_id
          AND d.physical_creation_token IS NOT NULL AND d.physical_revision = NEW.revision - 1
          AND (d.voided_at IS NULL) = (NEW.kind = 'void') AND m.archived_at IS NULL
    );
    SELECT RAISE(ABORT, 'COMPONENT_VOID_STATE_CHANGED') WHERE NEW.kind = 'void' AND NOT EXISTS (
        SELECT 1 FROM v2_physical_component_candidates WHERE id = NEW.definition_id
    );
    -- Sleeves in use would lose their component. Applied sleeves cannot be undone, so those stay blocked.
    SELECT RAISE(ABORT, 'COMPONENT_HAS_SLEEVES') WHERE NEW.kind = 'void' AND (
        EXISTS (SELECT 1 FROM v2_sleeve_requirements WHERE component_definition_id = NEW.definition_id)
        OR EXISTS (SELECT 1 FROM v2_sleeve_applications a JOIN v2_copy_components k ON k.id = a.copy_component_id
            WHERE k.component_definition_id = NEW.definition_id)
    );
    -- INSERT OR REPLACE must not remove an earlier event.
    SELECT RAISE(ABORT, 'COMPONENT_VOID_IMMUTABLE') WHERE EXISTS (
        SELECT 1 FROM v2_component_void_events WHERE definition_id = NEW.definition_id AND revision = NEW.revision
    );
END;

CREATE TRIGGER v2_component_void_events_apply
AFTER INSERT ON v2_component_void_events
BEGIN
    UPDATE v2_component_definitions
    SET voided_at = CASE NEW.kind WHEN 'void' THEN NEW.occurred_at END,
        physical_revision = NEW.revision, updated_at = CURRENT_TIMESTAMP
    WHERE id = NEW.definition_id;
END;

CREATE TRIGGER v2_component_void_events_no_update BEFORE UPDATE ON v2_component_void_events
BEGIN SELECT RAISE(ABORT, 'COMPONENT_VOID_IMMUTABLE'); END;

CREATE TRIGGER v2_component_void_events_no_delete BEFORE DELETE ON v2_component_void_events
BEGIN SELECT RAISE(ABORT, 'COMPONENT_VOID_IMMUTABLE'); END;

-- voided_at changes only together with its event.
CREATE TRIGGER v2_component_voided_at_guard
BEFORE UPDATE OF voided_at ON v2_component_definitions WHEN NEW.voided_at IS NOT OLD.voided_at
BEGIN
    SELECT RAISE(ABORT, 'COMPONENT_VOID_EVENT_REQUIRED') WHERE NOT EXISTS (
        SELECT 1 FROM v2_component_void_events e
        WHERE e.definition_id = OLD.id AND e.revision = NEW.physical_revision
          AND NEW.physical_revision = OLD.physical_revision + 1
          AND NEW.voided_at IS CASE e.kind WHEN 'void' THEN e.occurred_at END
    );
END;

CREATE TRIGGER v2_component_voided_at_insert_guard
BEFORE INSERT ON v2_component_definitions WHEN NEW.voided_at IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'COMPONENT_VOID_EVENT_REQUIRED'); END;

-- A voided component accepts no new sleeve requirement, whichever path writes it.
CREATE TRIGGER v2_sleeve_requirement_voided_insert
BEFORE INSERT ON v2_sleeve_requirements
WHEN EXISTS (SELECT 1 FROM v2_component_definitions WHERE id = NEW.component_definition_id AND voided_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'COMPONENT_VOIDED'); END;

CREATE TRIGGER v2_sleeve_requirement_voided_update
BEFORE UPDATE OF component_definition_id ON v2_sleeve_requirements
WHEN EXISTS (SELECT 1 FROM v2_component_definitions WHERE id = NEW.component_definition_id AND voided_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'COMPONENT_VOIDED'); END;
