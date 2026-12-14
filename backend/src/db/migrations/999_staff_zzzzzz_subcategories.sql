-- 2026-12-14: sub-categories. Additive only: one nullable column, so every existing category stays a main category
-- and every business keeps the category it has. Two levels: a parent is always a main category (checked in the
-- businesses service under a row lock on the parent). "Other" is always a main category.
ALTER TABLE categories ADD COLUMN IF NOT EXISTS parent_id UUID REFERENCES categories(id) ON DELETE RESTRICT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'categories_parent_valid') THEN
    ALTER TABLE categories ADD CONSTRAINT categories_parent_valid
      CHECK (parent_id IS NULL OR (parent_id <> id AND NOT is_system));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS ix_categories_parent ON categories(parent_id) WHERE parent_id IS NOT NULL;
