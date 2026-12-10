-- SET-S4 (SET-Q428～Q437): alternatives inside a collection set. An alternative is satisfied when every member
-- of any one of its options is owned; it counts as one required unit. Add-only: existing tables, triggers and the
-- immutable event table are unchanged, so code that does not read these tables keeps working.
CREATE TABLE v2_collection_set_alternatives (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  set_id INTEGER NOT NULL REFERENCES v2_collection_sets(id) ON DELETE RESTRICT,
  name TEXT NOT NULL CHECK (length(trim(name, char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279))) BETWEEN 1 AND 40),
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (typeof(sort_order) = 'integer'),
  -- Deleting an alternative only marks it; its options stay for reference.
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX v2_collection_set_alternatives_set ON v2_collection_set_alternatives(set_id, sort_order, id);

CREATE TABLE v2_collection_set_alternative_options (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  alternative_id INTEGER NOT NULL REFERENCES v2_collection_set_alternatives(id) ON DELETE RESTRICT,
  label TEXT NOT NULL CHECK (length(trim(label, char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279))) BETWEEN 1 AND 20),
  sort_order INTEGER NOT NULL DEFAULT 0 CHECK (typeof(sort_order) = 'integer')
);
CREATE INDEX v2_collection_set_alternative_options_alt ON v2_collection_set_alternative_options(alternative_id, sort_order, id);

CREATE TABLE v2_collection_set_option_members (
  option_id INTEGER NOT NULL REFERENCES v2_collection_set_alternative_options(id) ON DELETE RESTRICT,
  member_id INTEGER NOT NULL REFERENCES v2_collection_set_members(id) ON DELETE RESTRICT,
  PRIMARY KEY (option_id, member_id)
) WITHOUT ROWID;
CREATE INDEX v2_collection_set_option_members_member ON v2_collection_set_option_members(member_id);

-- Alternatives can only be created or changed while their set is active.
CREATE TRIGGER v2_collection_set_alternatives_insert_guard BEFORE INSERT ON v2_collection_set_alternatives BEGIN
  SELECT RAISE(ABORT, 'SET_ARCHIVED') WHERE NOT EXISTS (
    SELECT 1 FROM v2_collection_sets WHERE id = NEW.set_id AND archived_at IS NULL);
END;
CREATE TRIGGER v2_collection_set_alternatives_update_guard BEFORE UPDATE ON v2_collection_set_alternatives BEGIN
  SELECT RAISE(ABORT, 'ALTERNATIVE_IMMUTABLE') WHERE NEW.set_id <> OLD.set_id OR OLD.archived_at IS NOT NULL;
  SELECT RAISE(ABORT, 'SET_ARCHIVED') WHERE NOT EXISTS (
    SELECT 1 FROM v2_collection_sets WHERE id = NEW.set_id AND archived_at IS NULL);
END;
CREATE TRIGGER v2_collection_set_alternative_options_insert_guard BEFORE INSERT ON v2_collection_set_alternative_options BEGIN
  SELECT RAISE(ABORT, 'SET_ARCHIVED') WHERE NOT EXISTS (
    SELECT 1 FROM v2_collection_set_alternatives a JOIN v2_collection_sets s ON s.id = a.set_id
    WHERE a.id = NEW.alternative_id AND a.archived_at IS NULL AND s.archived_at IS NULL);
END;
CREATE TRIGGER v2_collection_set_alternative_options_update_guard BEFORE UPDATE ON v2_collection_set_alternative_options BEGIN
  SELECT RAISE(ABORT, 'ALTERNATIVE_IMMUTABLE');
END;

-- SET-Q429: an option member must be an active direct member of the alternative's own set.
CREATE TRIGGER v2_collection_set_option_members_insert_guard BEFORE INSERT ON v2_collection_set_option_members BEGIN
  SELECT RAISE(ABORT, 'SET_MEMBER_INVALID') WHERE NOT EXISTS (
    SELECT 1 FROM v2_collection_set_alternative_options o
    JOIN v2_collection_set_alternatives a ON a.id = o.alternative_id
    JOIN v2_collection_set_members m ON m.set_id = a.set_id
    WHERE o.id = NEW.option_id AND m.id = NEW.member_id AND m.archived_at IS NULL);
END;
CREATE TRIGGER v2_collection_set_option_members_update_guard BEFORE UPDATE ON v2_collection_set_option_members BEGIN
  SELECT RAISE(ABORT, 'ALTERNATIVE_IMMUTABLE');
END;
-- Editing replaces an alternative's options; deleted alternatives and archived sets keep theirs untouched.
CREATE TRIGGER v2_collection_set_alternative_options_delete_guard BEFORE DELETE ON v2_collection_set_alternative_options BEGIN
  SELECT RAISE(ABORT, 'ALTERNATIVE_IMMUTABLE') WHERE NOT EXISTS (
    SELECT 1 FROM v2_collection_set_alternatives a JOIN v2_collection_sets s ON s.id = a.set_id
    WHERE a.id = OLD.alternative_id AND a.archived_at IS NULL AND s.archived_at IS NULL);
END;
CREATE TRIGGER v2_collection_set_option_members_delete_guard BEFORE DELETE ON v2_collection_set_option_members BEGIN
  SELECT RAISE(ABORT, 'ALTERNATIVE_IMMUTABLE') WHERE NOT EXISTS (
    SELECT 1 FROM v2_collection_set_alternative_options o
    JOIN v2_collection_set_alternatives a ON a.id = o.alternative_id JOIN v2_collection_sets s ON s.id = a.set_id
    WHERE o.id = OLD.option_id AND a.archived_at IS NULL AND s.archived_at IS NULL);
END;

-- SET-Q436: a member still used by an active alternative cannot be removed or moved by the user. Members archived
-- together with their set (archived_with_set = 1) pass, and come back with the set on restore.
CREATE TRIGGER v2_collection_set_members_alternative_guard BEFORE UPDATE OF archived_at ON v2_collection_set_members
WHEN OLD.archived_at IS NULL AND NEW.archived_at IS NOT NULL AND NEW.archived_with_set = 0 BEGIN
  SELECT RAISE(ABORT, 'SET_MEMBER_IN_ALTERNATIVE') WHERE EXISTS (
    SELECT 1 FROM v2_collection_set_option_members om
    JOIN v2_collection_set_alternative_options o ON o.id = om.option_id
    JOIN v2_collection_set_alternatives a ON a.id = o.alternative_id
    WHERE om.member_id = NEW.id AND a.archived_at IS NULL);
END;
