ALTER TABLE v2_collection_items
ADD COLUMN counting_mode TEXT NOT NULL DEFAULT 'required'
  CHECK (counting_mode IN ('required', 'not_required'));
