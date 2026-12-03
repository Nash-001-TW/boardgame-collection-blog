ALTER TABLE v2_owned_copies ADD COLUMN inventory_revision INTEGER NOT NULL DEFAULT 0;

CREATE TABLE v2_copy_inventory_events (
    id INTEGER PRIMARY KEY,
    copy_id INTEGER NOT NULL REFERENCES v2_owned_copies(id) ON DELETE RESTRICT,
    collection_id INTEGER NOT NULL,
    seq INTEGER NOT NULL CHECK (seq >= 1),
    from_status TEXT NOT NULL CHECK (from_status IN ('in_collection','loaned','sold','gifted_away','lost','unknown')),
    to_status TEXT NOT NULL CHECK (to_status IN ('in_collection','loaned','sold','gifted_away','lost')),
    occurred_on TEXT NOT NULL,
    recorded_at INTEGER NOT NULL,
    counterparty TEXT,
    note TEXT,
    actor TEXT NOT NULL,
    request_key TEXT NOT NULL UNIQUE,
    request_hash TEXT NOT NULL,
    -- Persist the original response for retries after later writes to this collection.
    held_after INTEGER NOT NULL DEFAULT 0,
    box_result TEXT,
    UNIQUE (copy_id, seq)
);

CREATE TRIGGER v2_copy_inventory_events_insert
BEFORE INSERT ON v2_copy_inventory_events
BEGIN
    SELECT RAISE(ABORT, 'INVENTORY_TRANSITION_INVALID')
    WHERE NOT EXISTS (
        SELECT 1 FROM v2_owned_copies c
        WHERE c.id = NEW.copy_id AND c.collection_item_id = NEW.collection_id
          AND c.inventory_status = NEW.from_status AND NEW.seq = c.inventory_revision + 1
    ) OR NEW.from_status = NEW.to_status
      OR NEW.to_status NOT IN ('in_collection','loaned','sold','gifted_away','lost')
      OR (NEW.from_status IN ('sold','gifted_away','lost')
          AND (NEW.to_status <> 'in_collection' OR COALESCE(trim(NEW.note, char(9,10,11,12,13,32,160,12288)), '') = ''))
      OR (NEW.counterparty IS NOT NULL AND NEW.to_status NOT IN ('loaned','sold','gifted_away'))
      OR NEW.occurred_on NOT GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
      OR length(NEW.counterparty) > 100 OR length(NEW.note) > 500;

    -- Reject REPLACE conflicts before SQLite can delete the existing row.
    SELECT RAISE(ABORT, 'INVENTORY_EVENT_IMMUTABLE')
    WHERE EXISTS (
        SELECT 1 FROM v2_copy_inventory_events e WHERE e.id = NEW.id
          OR e.request_key = NEW.request_key OR (e.copy_id = NEW.copy_id AND e.seq = NEW.seq)
    );
END;

CREATE TRIGGER v2_copy_inventory_events_no_update BEFORE UPDATE ON v2_copy_inventory_events
BEGIN SELECT RAISE(ABORT, 'INVENTORY_EVENT_IMMUTABLE'); END;

CREATE TRIGGER v2_copy_inventory_events_no_delete BEFORE DELETE ON v2_copy_inventory_events
BEGIN SELECT RAISE(ABORT, 'INVENTORY_EVENT_IMMUTABLE'); END;

CREATE TRIGGER v2_copy_inventory_event_required
BEFORE UPDATE OF inventory_status, inventory_revision ON v2_owned_copies
WHEN NEW.inventory_status IS NOT OLD.inventory_status OR NEW.inventory_revision IS NOT OLD.inventory_revision
BEGIN
    SELECT RAISE(ABORT, 'INVENTORY_EVENT_REQUIRED')
    WHERE NEW.inventory_revision IS NOT OLD.inventory_revision + 1 OR NOT EXISTS (
        SELECT 1 FROM v2_copy_inventory_events e
        WHERE e.copy_id = OLD.id AND e.collection_id = OLD.collection_item_id
          AND e.seq = NEW.inventory_revision
          AND e.from_status = OLD.inventory_status AND e.to_status = NEW.inventory_status
    );
END;
