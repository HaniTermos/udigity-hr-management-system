/**
 * Multi-role SQL (999_staff_roles_multi): "employee holds role X" means X is the primary role
 * (`employees.role`) OR one of the additional roles (`employee_roles`). Use these instead of `e.role = ...`
 * whenever the question is "who can act as X" (agents to assign, developers to pick, filters by role).
 * `alias` is the `employees` alias; `roleExpr` / `rolesExpr` are SQL expressions (a `$n` placeholder or a
 * quoted literal), never user text.
 */
const IDENT = /^[a-z_][a-z0-9_]*$/i;

function checkAlias(alias: string): void {
  if (!IDENT.test(alias)) throw new Error('roleSql: alias must be a plain identifier');
}

/** text[] of every role of the employee aliased `e`: primary first, then the additional roles (by id). */
export const HELD_ROLES_SQL =
  'ARRAY[e.role::text] || ARRAY(SELECT er.role_id::text FROM employee_roles er WHERE er.employee_id = e.id AND er.role_id <> e.role ORDER BY er.role_id)';

/** `alias` holds the single role `roleExpr`. */
export function holdsRoleSql(alias: string, roleExpr: string): string {
  checkAlias(alias);
  return `(${alias}.role = ${roleExpr} OR EXISTS (SELECT 1 FROM employee_roles er WHERE er.employee_id = ${alias}.id AND er.role_id = ${roleExpr}))`;
}

/** `alias` holds at least one role of the text[] expression `rolesExpr`. */
export function holdsAnyRoleSql(alias: string, rolesExpr: string): string {
  checkAlias(alias);
  return `(${alias}.role = ANY(${rolesExpr}) OR EXISTS (SELECT 1 FROM employee_roles er WHERE er.employee_id = ${alias}.id AND er.role_id = ANY(${rolesExpr})))`;
}
