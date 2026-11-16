-- Fix-up of 999_staff_z_employee_delete (2026-11-16). That migration granted the app role DELETE on `employees`,
-- which the production start-up guard (shared/runtimeRole.ts, review D-01) correctly refuses: people records are
-- never hard-deleted by the app role. Instead:
--   1) The app grant list (migration 998's udigity_apply_app_grants) gains the account tables the app legitimately
--      deletes from: employee_roles (multi-role edits) and two_factor_recovery_codes (account deletion, anonymized
--      path). Re-applying it drops every other DELETE, including employees, credentials and employee_schedules.
--   2) The ONLY way an employee row is removed is udigity_remove_unused_employee(): SECURITY DEFINER, owned by the
--      migrator, it removes the account's own rows and the employee, and returns false (changing nothing) as soon as
--      any history row refers to the employee (every history FK is ON DELETE RESTRICT).

CREATE OR REPLACE FUNCTION udigity_apply_app_grants() RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  t TEXT;
  delete_tables TEXT[] := ARRAY[
    'sessions', 'idempotency_records', 'notification_deliveries', 'reminders', 'outbox_consumer_runs',
    'outbox_events', 'background_jobs', 'notification_secrets', 'security_tokens', 'contact_reservations',
    'worker_heartbeats', 'business_phones', 'social_accounts', 'role_permissions', 'two_factor_factors',
    -- 2026-11-16: multi-role edits and account deletion (anonymized path). Not credentials: review H requires the app
    -- never to delete a password row; the anonymized path overwrites it with an unusable hash instead.
    'employee_roles', 'two_factor_recovery_codes'];
  append_only_tables TEXT[] := ARRAY[
    'business_edit_history', 'call_attempts', 'deal_changes', 'project_changes', 'meeting_changes',
    'follow_up_changes', 'outcome_reopenings', 'employee_schedules', 'attendance_settings_versions',
    'attendance_exceptions', 'export_records'];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'udigity_app') THEN
    RAISE NOTICE 'udigity_app role missing: grants skipped (DEV-R5)';
    RETURN;
  END IF;
  GRANT USAGE ON SCHEMA public TO udigity_app;
  GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO udigity_app;
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO udigity_app;
  REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM udigity_app;
  FOREACH t IN ARRAY delete_tables LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('GRANT DELETE ON public.%I TO udigity_app', t);
    END IF;
  END LOOP;
  FOREACH t IN ARRAY append_only_tables LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('REVOKE UPDATE ON public.%I FROM udigity_app', t);
    END IF;
  END LOOP;
  REVOKE INSERT, UPDATE ON business_phone_registry FROM udigity_app;
  REVOKE UPDATE ON audit_events FROM udigity_app;
  REVOKE INSERT, UPDATE ON schema_migrations FROM udigity_app;
  EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public REVOKE DELETE, TRUNCATE ON TABLES FROM udigity_app', current_user);
  EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO udigity_app', current_user);
END;
$$;
REVOKE ALL ON FUNCTION udigity_apply_app_grants() FROM PUBLIC;

DO $$
BEGIN
  PERFORM udigity_apply_app_grants();
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'app grants skipped (insufficient privilege); run SELECT udigity_apply_app_grants() as the owner';
END $$;

-- Removes an employee that has NO history. Returns true when removed, false (nothing changed) when any history row
-- refers to it. The plpgsql EXCEPTION block runs in a subtransaction, so a refusal also undoes the own-row deletes.
CREATE OR REPLACE FUNCTION udigity_remove_unused_employee(p_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  DELETE FROM sessions WHERE employee_id = p_id;
  DELETE FROM two_factor_recovery_codes WHERE employee_id = p_id;
  DELETE FROM two_factor_factors WHERE employee_id = p_id;
  DELETE FROM security_tokens WHERE employee_id = p_id;
  DELETE FROM credentials WHERE employee_id = p_id;
  DELETE FROM employee_roles WHERE employee_id = p_id;
  DELETE FROM employee_schedules WHERE employee_id = p_id;
  DELETE FROM notification_deliveries WHERE recipient_id = p_id;
  DELETE FROM reminders WHERE recipient_id = p_id;
  DELETE FROM idempotency_records WHERE actor_id = p_id;
  DELETE FROM employees WHERE id = p_id;
  RETURN FOUND;
EXCEPTION WHEN restrict_violation OR foreign_key_violation THEN
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION udigity_remove_unused_employee(uuid) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'udigity_app') THEN
    GRANT EXECUTE ON FUNCTION udigity_remove_unused_employee(uuid) TO udigity_app;
  END IF;
END $$;
