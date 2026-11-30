-- Track only decisions made by the new writer. Existing counts stay eligible
-- for their first decision without inventing a confirmation time or history.
CREATE TABLE v2_box_completion_transitions (
    copy_id INTEGER NOT NULL REFERENCES v2_owned_copies(id) ON DELETE RESTRICT,
    collection_id INTEGER NOT NULL REFERENCES v2_collection_items(id) ON DELETE RESTRICT,
    seq INTEGER NOT NULL CHECK (seq >= 1),
    kind TEXT NOT NULL CHECK (kind IN ('achieved', 'lost')),
    occurred_at INTEGER NOT NULL,
    completed_on TEXT,
    n INTEGER NOT NULL CHECK (n >= 0),
    m INTEGER NOT NULL CHECK (m BETWEEN 0 AND n),
    u INTEGER NOT NULL CHECK (u >= 0),
    reasons TEXT NOT NULL CHECK (json_type(reasons) = 'array'),
    rule_version TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('manual', 'system')),
    actor TEXT,
    PRIMARY KEY (copy_id, seq),
    CHECK ((source = 'manual' AND length(trim(actor)) > 0 AND actor IS NOT NULL)
        OR (source = 'system' AND actor IS NULL)),
    CHECK ((kind = 'achieved' AND n > 0 AND m = n AND u = 0 AND reasons = '[]')
        OR (kind = 'lost' AND json_array_length(reasons) > 0 AND completed_on IS NULL))
) STRICT;

-- A decision snapshot keeps the live confirmation tied to its transition.
-- Store the post-write generation that the accepted decision describes.
-- Text preserves the full SQLite generation across the JavaScript boundary.
CREATE TABLE v2_box_completion_current (
    copy_id INTEGER PRIMARY KEY REFERENCES v2_owned_copies(id) ON DELETE RESTRICT,
    collection_id INTEGER NOT NULL REFERENCES v2_collection_items(id) ON DELETE RESTRICT,
    status TEXT NOT NULL CHECK (status IN ('complete', 'incomplete')),
    transition_seq INTEGER,
    rule_version TEXT NOT NULL,
    generation TEXT NOT NULL,
    decided_at INTEGER NOT NULL,
    FOREIGN KEY (copy_id, transition_seq) REFERENCES v2_box_completion_transitions(copy_id, seq) ON DELETE RESTRICT
) STRICT;

-- The first batch statement records the actual previous value and claims
-- the request key. The optional transition is inserted later in the batch.
CREATE TABLE v2_count_events (
    copy_id INTEGER NOT NULL REFERENCES v2_owned_copies(id) ON DELETE RESTRICT,
    definition_id INTEGER NOT NULL REFERENCES v2_component_definitions(id) ON DELETE RESTRICT,
    collection_id INTEGER NOT NULL REFERENCES v2_collection_items(id) ON DELETE RESTRICT,
    seq INTEGER NOT NULL CHECK (seq >= 1),
    count_revision INTEGER NOT NULL CHECK (count_revision >= 1),
    actual INTEGER NOT NULL CHECK (actual >= 0),
    counted_on TEXT NOT NULL,
    occurred_at INTEGER NOT NULL,
    before_exists INTEGER NOT NULL CHECK (before_exists IN (0, 1)),
    before_actual INTEGER,
    before_counted_on TEXT,
    before_status TEXT,
    before_revision INTEGER,
    expected INTEGER,
    definition_revision INTEGER NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('manual', 'system')),
    actor TEXT,
    request_key TEXT NOT NULL UNIQUE,
    request_hash TEXT NOT NULL,
    transition_seq INTEGER,
    PRIMARY KEY (copy_id, seq),
    UNIQUE (copy_id, definition_id, count_revision),
    FOREIGN KEY (copy_id, transition_seq) REFERENCES v2_box_completion_transitions(copy_id, seq)
        ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
    CHECK ((source = 'manual' AND length(trim(actor)) > 0 AND actor IS NOT NULL)
        OR (source = 'system' AND actor IS NULL)),
    CHECK ((before_exists = 0 AND before_actual IS NULL AND before_counted_on IS NULL
        AND before_status IS NULL AND before_revision IS NULL)
        OR (before_exists = 1 AND before_status IS NOT NULL AND before_revision IS NOT NULL))
) STRICT;

-- Validate ownership and order on insert, including INSERT OR REPLACE.
CREATE TRIGGER v2_count_events_insert
BEFORE INSERT ON v2_count_events
BEGIN
    SELECT RAISE(ABORT, 'COUNT_EVENT_TARGET_INVALID') WHERE NOT EXISTS (
        SELECT 1 FROM v2_owned_copies c JOIN v2_component_definitions d
          ON d.collection_item_id = c.collection_item_id
        WHERE c.id = NEW.copy_id AND d.id = NEW.definition_id AND c.collection_item_id = NEW.collection_id
    );
    SELECT RAISE(ABORT, 'COUNT_EVENT_SEQUENCE_INVALID') WHERE NEW.seq <> 1 + COALESCE((
        SELECT MAX(seq) FROM v2_count_events WHERE copy_id = NEW.copy_id
    ), 0) OR EXISTS (
        SELECT 1 FROM v2_count_events WHERE copy_id = NEW.copy_id
          AND definition_id = NEW.definition_id AND count_revision = NEW.count_revision
    ) OR EXISTS (
        SELECT 1 FROM v2_count_events WHERE request_key = NEW.request_key
    );
END;

CREATE TRIGGER v2_count_events_no_update BEFORE UPDATE ON v2_count_events
BEGIN SELECT RAISE(ABORT, 'COUNT_EVENT_IMMUTABLE'); END;

CREATE TRIGGER v2_count_events_no_delete BEFORE DELETE ON v2_count_events
BEGIN SELECT RAISE(ABORT, 'COUNT_EVENT_IMMUTABLE'); END;

CREATE TRIGGER v2_box_completion_transitions_insert
BEFORE INSERT ON v2_box_completion_transitions
BEGIN
    SELECT RAISE(ABORT, 'BOX_TRANSITION_TARGET_INVALID') WHERE NOT EXISTS (
        SELECT 1 FROM v2_owned_copies WHERE id = NEW.copy_id AND collection_item_id = NEW.collection_id
    );
    SELECT RAISE(ABORT, 'BOX_TRANSITION_SEQUENCE_INVALID')
    WHERE NEW.seq <> 1 + COALESCE((SELECT MAX(seq) FROM v2_box_completion_transitions WHERE copy_id = NEW.copy_id), 0)
       OR NEW.kind = COALESCE((SELECT kind FROM v2_box_completion_transitions
                              WHERE copy_id = NEW.copy_id AND seq = NEW.seq - 1), 'lost');
END;

CREATE TRIGGER v2_box_completion_transitions_no_update BEFORE UPDATE ON v2_box_completion_transitions
BEGIN SELECT RAISE(ABORT, 'BOX_TRANSITION_IMMUTABLE'); END;

CREATE TRIGGER v2_box_completion_transitions_no_delete BEFORE DELETE ON v2_box_completion_transitions
BEGIN SELECT RAISE(ABORT, 'BOX_TRANSITION_IMMUTABLE'); END;

-- Validate both insert and update because the writer upserts the snapshot.
CREATE TRIGGER v2_box_completion_current_insert
BEFORE INSERT ON v2_box_completion_current
BEGIN
    SELECT RAISE(ABORT, 'BOX_CURRENT_INVALID') WHERE NOT EXISTS (
        SELECT 1 FROM v2_owned_copies WHERE id = NEW.copy_id AND collection_item_id = NEW.collection_id
    ) OR NEW.transition_seq IS NOT (SELECT MAX(seq) FROM v2_box_completion_transitions WHERE copy_id = NEW.copy_id)
      OR NEW.status IS NOT COALESCE((SELECT CASE kind WHEN 'achieved' THEN 'complete' ELSE 'incomplete' END
        FROM v2_box_completion_transitions WHERE copy_id = NEW.copy_id AND seq = NEW.transition_seq), 'incomplete');
END;

CREATE TRIGGER v2_box_completion_current_update
BEFORE UPDATE ON v2_box_completion_current
BEGIN
    SELECT RAISE(ABORT, 'BOX_CURRENT_INVALID') WHERE NEW.copy_id <> OLD.copy_id
      OR NEW.collection_id <> OLD.collection_id
      OR NEW.transition_seq IS NOT (SELECT MAX(seq) FROM v2_box_completion_transitions WHERE copy_id = NEW.copy_id)
      OR NEW.status IS NOT COALESCE((SELECT CASE kind WHEN 'achieved' THEN 'complete' ELSE 'incomplete' END
        FROM v2_box_completion_transitions WHERE copy_id = NEW.copy_id AND seq = NEW.transition_seq), 'incomplete');
END;

CREATE TRIGGER v2_box_completion_current_no_delete BEFORE DELETE ON v2_box_completion_current
BEGIN SELECT RAISE(ABORT, 'BOX_CURRENT_IMMUTABLE'); END;

-- Create checks complete decisions by collection before loading evidence.
CREATE INDEX v2_box_completion_current_collection_status
    ON v2_box_completion_current(collection_id, status, copy_id);
