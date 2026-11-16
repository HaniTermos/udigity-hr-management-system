-- Owner decision 2026-11-16: an employee can hold more than one role (e.g. Call Center + Data Entry, or a custom
-- "Marketer" role next to Data Entry). `employees.role` stays the PRIMARY role (everything that reads one role
-- keeps working); this table holds the ADDITIONAL roles. Access is the union of all of them (shared/access.ts,
-- modules/access/service.ts). The Owner role is never combined: it cannot be an additional role, and an Owner
-- has no additional roles (enforced here and in modules/employees/service.ts).
-- Additive only. Table-level grants (default privileges of the owner role) cover the new table.
CREATE TABLE IF NOT EXISTS employee_roles (
  employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  role_id VARCHAR(50) NOT NULL REFERENCES custom_roles(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (employee_id, role_id),
  CONSTRAINT employee_roles_not_owner CHECK (role_id <> 'owner')
);

CREATE INDEX IF NOT EXISTS idx_employee_roles_role ON employee_roles(role_id);
