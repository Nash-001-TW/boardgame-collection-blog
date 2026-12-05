-- Collection sets are independent of collection records and purchase data.
CREATE TABLE v2_collection_sets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_set_id INTEGER REFERENCES v2_collection_sets(id) ON DELETE RESTRICT,
  depth INTEGER NOT NULL CHECK (typeof(depth) = 'integer' AND depth BETWEEN 1 AND 3),
  name TEXT NOT NULL CHECK (length(trim(name, char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279))) BETWEEN 1 AND 80),
  notes TEXT CHECK (length(notes) <= 2000),
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (typeof(sort_order) = 'integer'),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (typeof(revision) = 'integer' AND revision >= 1),
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX v2_collection_sets_parent ON v2_collection_sets(parent_set_id, sort_order, id);

CREATE TABLE v2_collection_set_members (
  id INTEGER PRIMARY KEY,
  set_id INTEGER NOT NULL REFERENCES v2_collection_sets(id) ON DELETE RESTRICT,
  bgg_id INTEGER,
  notbgg_seq INTEGER,
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (typeof(sort_order) = 'integer'),
  archived_at TEXT,
  -- Only members archived by the set itself are eligible for restoration.
  archived_with_set INTEGER NOT NULL DEFAULT 0 CHECK (archived_with_set IN (0,1) AND (archived_with_set = 0 OR archived_at IS NOT NULL)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((bgg_id IS NULL AND typeof(notbgg_seq) = 'integer' AND notbgg_seq > 0)
      OR (notbgg_seq IS NULL AND typeof(bgg_id) = 'integer' AND bgg_id > 0))
);
CREATE INDEX v2_collection_set_members_order ON v2_collection_set_members(set_id, sort_order, id);
CREATE UNIQUE INDEX v2_collection_set_members_bgg ON v2_collection_set_members(set_id, bgg_id)
  WHERE archived_at IS NULL AND bgg_id IS NOT NULL;
CREATE UNIQUE INDEX v2_collection_set_members_notbgg ON v2_collection_set_members(set_id, notbgg_seq)
  WHERE archived_at IS NULL AND notbgg_seq IS NOT NULL;

CREATE TABLE v2_collection_set_events (
  id INTEGER PRIMARY KEY,
  set_id INTEGER NOT NULL REFERENCES v2_collection_sets(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  operation TEXT NOT NULL CHECK (operation IN ('create','update','move','reorder','archive','restore','member_add','member_remove','member_reorder','member_move')),
  actor TEXT NOT NULL,
  occurred_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  request_key TEXT NOT NULL UNIQUE,
  request_hash TEXT NOT NULL,
  result_json TEXT NOT NULL CHECK (json_valid(result_json)),
  UNIQUE (set_id, revision)
);

CREATE TRIGGER v2_collection_set_events_guard BEFORE INSERT ON v2_collection_set_events BEGIN
  SELECT RAISE(ABORT, 'REVISION_CONFLICT') WHERE NEW.set_id IS NULL;
  -- REPLACE must not bypass the DELETE trigger when recursive triggers are disabled.
  SELECT RAISE(ABORT, 'SET_EVENT_IMMUTABLE') WHERE EXISTS (
    SELECT 1 FROM v2_collection_set_events e
    WHERE e.id = NEW.id OR e.request_key = NEW.request_key OR (e.set_id = NEW.set_id AND e.revision = NEW.revision)
  );
END;
CREATE TRIGGER v2_collection_set_events_no_update BEFORE UPDATE ON v2_collection_set_events BEGIN
  SELECT RAISE(ABORT, 'SET_EVENT_IMMUTABLE');
END;
CREATE TRIGGER v2_collection_set_events_no_delete BEFORE DELETE ON v2_collection_set_events BEGIN
  SELECT RAISE(ABORT, 'SET_EVENT_IMMUTABLE');
END;

CREATE TRIGGER v2_collection_sets_insert_guard BEFORE INSERT ON v2_collection_sets BEGIN
  SELECT RAISE(ABORT, 'SET_CYCLE') WHERE NEW.parent_set_id = NEW.id;
  SELECT RAISE(ABORT, 'SET_DEPTH') WHERE NEW.depth NOT BETWEEN 1 AND 3
    OR NEW.depth IS NOT (SELECT CASE WHEN NEW.parent_set_id IS NULL THEN 1 ELSE p.depth + 1 END
      FROM (SELECT 1) LEFT JOIN v2_collection_sets p ON p.id = NEW.parent_set_id);
  SELECT RAISE(ABORT, 'SET_PARENT_ARCHIVED') WHERE EXISTS (
    SELECT 1 FROM v2_collection_sets WHERE id = NEW.parent_set_id AND archived_at IS NOT NULL);
END;

CREATE TRIGGER v2_collection_sets_update_guard BEFORE UPDATE ON v2_collection_sets BEGIN
  SELECT RAISE(ABORT, 'SET_CYCLE') WHERE NEW.parent_set_id IS NOT OLD.parent_set_id AND EXISTS (
    WITH RECURSIVE descendants(id) AS (
      SELECT OLD.id UNION SELECT s.id FROM v2_collection_sets s JOIN descendants d ON s.parent_set_id = d.id
    ) SELECT 1 FROM descendants WHERE id = NEW.parent_set_id
  );
  SELECT RAISE(ABORT, 'SET_PARENT_ARCHIVED') WHERE
    (NEW.archived_at IS NULL OR NEW.parent_set_id IS NOT OLD.parent_set_id) AND EXISTS (
      SELECT 1 FROM v2_collection_sets WHERE id = NEW.parent_set_id AND archived_at IS NOT NULL);
  SELECT RAISE(ABORT, 'SET_DEPTH') WHERE NEW.depth NOT BETWEEN 1 AND 3
    OR NEW.depth IS NOT (SELECT CASE WHEN NEW.parent_set_id IS NULL THEN 1 ELSE p.depth + 1 END
      FROM (SELECT 1) LEFT JOIN v2_collection_sets p ON p.id = NEW.parent_set_id)
    OR ((NEW.depth <> OLD.depth OR NEW.parent_set_id IS NOT OLD.parent_set_id) AND EXISTS (
      WITH RECURSIVE descendants(id, depth) AS (
        SELECT OLD.id, NEW.depth UNION ALL
        SELECT s.id, d.depth + 1 FROM v2_collection_sets s JOIN descendants d ON s.parent_set_id = d.id
      ) SELECT 1 FROM descendants WHERE depth > 3
    ));
  SELECT RAISE(ABORT, 'SET_HAS_CHILDREN') WHERE NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL
    AND EXISTS (SELECT 1 FROM v2_collection_sets WHERE parent_set_id = OLD.id AND archived_at IS NULL);
END;

CREATE TRIGGER v2_collection_set_members_insert_guard BEFORE INSERT ON v2_collection_set_members BEGIN
  -- The API passes NULL only when its cross-set INSERT guard finds a conflict.
  SELECT RAISE(ABORT, 'SET_MEMBER_ELSEWHERE') WHERE NEW.set_id IS NULL;
  SELECT RAISE(ABORT, 'SET_ARCHIVED') WHERE NOT EXISTS (
    SELECT 1 FROM v2_collection_sets WHERE id = NEW.set_id AND archived_at IS NULL);
  SELECT RAISE(ABORT, 'SET_MEMBER_INVALID') WHERE NEW.notbgg_seq IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM notbgg_games WHERE seq = NEW.notbgg_seq AND archived_at IS NULL);
END;

CREATE TRIGGER v2_collection_set_members_update_guard BEFORE UPDATE ON v2_collection_set_members
WHEN NEW.archived_at IS NULL OR NEW.set_id <> OLD.set_id OR NEW.notbgg_seq IS NOT OLD.notbgg_seq BEGIN
  SELECT RAISE(ABORT, 'SET_ARCHIVED') WHERE NOT EXISTS (
    SELECT 1 FROM v2_collection_sets WHERE id = NEW.set_id AND archived_at IS NULL);
  SELECT RAISE(ABORT, 'SET_MEMBER_INVALID') WHERE NEW.notbgg_seq IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM notbgg_games WHERE seq = NEW.notbgg_seq AND archived_at IS NULL);
END;

CREATE TRIGGER v2_collection_sets_archive_members AFTER UPDATE OF archived_at ON v2_collection_sets
WHEN OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL BEGIN
  UPDATE v2_collection_set_members SET archived_at = NEW.archived_at, archived_with_set = 1
    WHERE set_id = NEW.id AND archived_at IS NULL;
END;

CREATE TRIGGER v2_collection_sets_restore_members AFTER UPDATE OF archived_at ON v2_collection_sets
WHEN OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL BEGIN
  UPDATE v2_collection_set_members SET archived_at = NULL, archived_with_set = 0
    WHERE set_id = NEW.id AND archived_with_set = 1;
END;
