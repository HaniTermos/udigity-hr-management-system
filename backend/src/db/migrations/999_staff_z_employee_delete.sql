-- Owner decision 2026-11-16: the Owner can delete an employee account ("smart delete", modules/employees/service.ts).
--   * No work history: the account and its own rows (password, sessions, tokens, 2FA, roles, schedule, its
--     notification/reminder rows) are removed. Every history table references employees with ON DELETE RESTRICT,
--     so the database itself refuses the removal when any history exists.
--   * History exists: the row stays (history keeps pointing at it) but is anonymized: name "Deleted employee",
--     placeholder email, no phone/department/title, deactivated, password/2FA/roles removed, deleted_at set.
-- Named 999_staff_z… so it sorts after 999_staff_roles_multi (employee_roles must exist for the grant).
ALTER TABLE employees ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

-- Least privilege (init/10-app-role.sh: "a migration grants DELETE per table when needed"): DELETE only on the
-- account's own tables. History tables and audit_events stay without DELETE.
-- SUPERSEDED by 999_staff_zz_employee_delete_fn (the grant on employees/employee_schedules is revoked there; the
-- production start-up guard refuses DELETE on employees). Kept unchanged because it already ran in production.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'udigity_app') THEN
    GRANT DELETE ON employees, credentials, employee_roles, two_factor_recovery_codes, two_factor_factors,
      employee_schedules, sessions, security_tokens, notification_deliveries, reminders, idempotency_records
      TO udigity_app;
  END IF;
END $$;
