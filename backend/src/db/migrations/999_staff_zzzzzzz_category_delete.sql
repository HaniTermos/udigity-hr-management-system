-- 2026-12-14: the Owner can delete a category. No data is changed here. The app role still has no DELETE on `categories`
-- (review D-01); this function is the only way. It removes one category that nothing uses: the ON DELETE RESTRICT keys
-- from businesses and sub-categories make it fail otherwise, and the built-in "Other" is never removed.
CREATE OR REPLACE FUNCTION udigity_delete_category(p_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  DELETE FROM categories WHERE id = p_id AND NOT is_system;
  RETURN FOUND;
EXCEPTION WHEN restrict_violation OR foreign_key_violation THEN
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION udigity_delete_category(uuid) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'udigity_app') THEN
    GRANT EXECUTE ON FUNCTION udigity_delete_category(uuid) TO udigity_app;
  END IF;
END $$;
