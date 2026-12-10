-- SET-S3-20261208-01 (SET-Q412): each set member is required or optional for the set's completion.
-- Add-only: existing members become required, so current completion figures stay unchanged.
-- No table rebuild, trigger, index or event-table change (SET-Q416 B records role changes as 'update').
ALTER TABLE v2_collection_set_members
  ADD COLUMN role TEXT NOT NULL DEFAULT 'required' CHECK (role IN ('required','optional'));
