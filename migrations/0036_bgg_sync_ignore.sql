-- BGG-IGNORE (2026-12-11, amends UI-D6): an admin may mark a failed BGG sync as ignored, with a reason, so
-- the dashboard failure count and the "failed" filter skip it. The sync record itself (status, error code,
-- attempt times) is unchanged. Add-only nullable columns: code that does not read them keeps working.
-- A later successful sync clears the mark; a failed retry keeps it.
ALTER TABLE bgg_games ADD COLUMN ignored_at TEXT;
ALTER TABLE bgg_games ADD COLUMN ignored_by TEXT;
ALTER TABLE bgg_games ADD COLUMN ignored_reason TEXT;
