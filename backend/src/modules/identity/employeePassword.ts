/**
 * Operator CLI: give an employee a temporary password without email. Owner: BE1.
 *
 * Run on the server by the operator (never over HTTP):
 *   npx tsx src/modules/identity/employeePassword.ts --email person@company.tld --reason "handed over in person"
 *   (production image) node dist/modules/identity/employeePassword.js --email ... --reason "..."
 *
 * For an active, non-Owner employee: sets a random temporary password (printed ONCE to this terminal, nothing is
 * logged elsewhere), clears any sign-in lockout, voids outstanding invitation / reset links (so an old link cannot
 * overwrite it), ends the employee's sessions and records `password.set_by_operator` in the audit log. Like every
 * non-Owner password it is also viewable by the Owner in the app (passwordView.ts).
 * The same action is available to the Owner in the app (Employees > employee > Set temporary password).
 *
 * Owners are refused: they use the reset link from the sign-in page, or bootstrap.ts for 2FA recovery.
 */
import { fileURLToPath } from 'url';
import type { PoolClient } from 'pg';
import { pool, withTransaction } from '../../db/pool.js';
import { recordAuditEvent } from '../admin/audit.js';
import { applyAssignedPassword, temporaryPassword } from './passwordView.js';

export { temporaryPassword };

export interface EmployeePasswordArgs {
  email?: string;
  reason?: string;
}

export function parseEmployeePasswordArgs(argv: string[]): EmployeePasswordArgs {
  const out: EmployeePasswordArgs = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--email') out.email = argv[++i];
    else if (a === '--reason') out.reason = argv[++i];
    else throw new Error(`Unknown argument ${a}`);
  }
  return out;
}

export interface EmployeePasswordResult {
  employeeId: string;
  email: string;
  fullName: string;
  password: string;
  endedSessions: number;
}

const SOURCE = 'CLI-employee-password';

export async function setTemporaryPassword(args: EmployeePasswordArgs): Promise<EmployeePasswordResult> {
  const email = args.email?.trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new Error('--email is required');
  const reason = args.reason?.trim();
  if (!reason) throw new Error('--reason is required (why email is not used, e.g. "handed over in person")');

  const password = temporaryPassword();

  return withTransaction(async (client: PoolClient) => {
    const { rows } = await client.query<{ id: string; email: string; full_name: string; role: string; is_active: boolean }>(
      'SELECT id, email, full_name, role, is_active FROM employees WHERE LOWER(email) = $1 FOR UPDATE',
      [email]
    );
    const emp = rows[0];
    if (!emp) throw new Error('No employee with that email. Create the employee in the app first (Employees > Add).');
    if (!emp.is_active) throw new Error('That employee is deactivated. Reactivate them in the app first.');
    if (emp.role === 'owner') {
      throw new Error('Owners are not handled here: use the reset link on the sign-in page, or bootstrap.ts for 2FA recovery.');
    }

    const applied = await applyAssignedPassword(client, emp, password);
    await recordAuditEvent(client, {
      eventName: 'password.set_by_operator', // placeholder name; needs approval (G2)
      entityType: 'employee',
      entityId: emp.id,
      reason: reason.slice(0, 500),
      payload: { via: 'cli', ...applied },
      sourceWorkflow: SOURCE,
    });
    return { employeeId: emp.id, email: emp.email, fullName: emp.full_name, password, endedSessions: applied.endedSessions };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  setTemporaryPassword(parseEmployeePasswordArgs(process.argv.slice(2)))
    .then(async (r) => {
      // Printed once, to the operator's terminal only.
      console.log(`Temporary password for ${r.fullName} <${r.email}> (shown once): ${r.password}`);
      console.log('Give it to the employee privately. They sign in, then change it in Profile.');
      console.log('Earlier invitation / reset links no longer work.');
      await pool.end();
      process.exit(0);
    })
    .catch(async (err: Error) => {
      console.error(`Setting the password failed: ${err.message}`);
      await pool.end();
      process.exit(1);
    });
}
