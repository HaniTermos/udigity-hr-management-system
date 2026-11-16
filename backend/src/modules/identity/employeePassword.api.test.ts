/**
 * Operator CLI: temporary employee password (employeePassword.ts). Unit part always runs; the DB part needs
 * TEST_DATABASE_URL.
 */
import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { app } from '../../app.js';
import { pool, query } from '../../db/pool.js';
import { parseEmployeePasswordArgs, setTemporaryPassword, temporaryPassword } from './employeePassword.js';

const hasTestDb = Boolean(process.env.TEST_DATABASE_URL);
const ORIGIN = 'http://localhost:3000';
const uniq = () => `${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;

describe('employee password CLI: arguments and generator', () => {
  it('parses --email and --reason and rejects unknown flags', () => {
    expect(parseEmployeePasswordArgs(['--email', 'a@b.co', '--reason', 'in person'])).toEqual({ email: 'a@b.co', reason: 'in person' });
    expect(() => parseEmployeePasswordArgs(['--role', 'owner'])).toThrow(/Unknown argument/);
  });

  it('generates distinct readable passwords', () => {
    const a = temporaryPassword();
    expect(a).toMatch(/^[a-hj-km-np-z2-9]{5}(-[a-hj-km-np-z2-9]{5}){3}$/);
    expect(new Set(Array.from({ length: 50 }, temporaryPassword)).size).toBe(50);
  });

  it('requires --email and --reason before touching the database', async () => {
    await expect(setTemporaryPassword({ reason: 'x' })).rejects.toThrow(/--email/);
    await expect(setTemporaryPassword({ email: 'a@b.co' })).rejects.toThrow(/--reason/);
  });
});

describe.skipIf(!hasTestDb)('employee password CLI against the database', { timeout: 30_000 }, () => {
  afterAll(async () => {
    await pool.end();
  });

  async function employee(role: string, active = true, withCredential = false): Promise<{ id: string; email: string }> {
    const email = `cli.pw.${uniq()}@test.local`;
    const { rows } = await query<{ id: string }>(
      `INSERT INTO employees (email, full_name, role, is_active) VALUES ($1, 'CLI Person', $2, $3) RETURNING id`,
      [email, role, active]
    );
    if (withCredential) {
      await query('INSERT INTO credentials (employee_id, password_hash) VALUES ($1, $2)', [rows[0].id, await bcrypt.hash('Old password 123!', 4)]);
    }
    return { id: rows[0].id, email };
  }

  const login = (email: string, password: string) => request(app).post('/api/auth/login').set('Origin', ORIGIN).send({ email, password });

  it('sets a password the employee can sign in with, voids open links and audits', async () => {
    const emp = await employee('developer');
    await query(
      `INSERT INTO security_tokens (employee_id, purpose, token_hash, expires_at) VALUES ($1, 'credential_setup', $2, now() + interval '1 day')`,
      [emp.id, `cli-test-${uniq()}`]
    );
    const r = await setTemporaryPassword({ email: emp.email.toUpperCase(), reason: 'handed over in person' });
    expect(r.employeeId).toBe(emp.id);

    expect((await login(emp.email, r.password)).status).toBe(200);
    const open = await query(
      `SELECT 1 FROM security_tokens WHERE employee_id = $1 AND used_at IS NULL AND superseded_at IS NULL`,
      [emp.id]
    );
    expect(open.rowCount).toBe(0);
    const audit = await query(`SELECT 1 FROM audit_events WHERE event_name = 'password.set_by_operator' AND entity_id = $1`, [emp.id]);
    expect(audit.rowCount).toBe(1);
  });

  it('replaces an existing password and ends existing sessions', async () => {
    const emp = await employee('developer', true, true);
    const before = await login(emp.email, 'Old password 123!');
    expect(before.status).toBe(200);
    const r = await setTemporaryPassword({ email: emp.email, reason: 'forgot password, no email' });
    expect(r.endedSessions).toBeGreaterThanOrEqual(1);
    expect((await login(emp.email, 'Old password 123!')).status).toBe(401);
    expect((await login(emp.email, r.password)).status).toBe(200);
  });

  it('refuses Owners, deactivated and unknown accounts', async () => {
    const owner = await employee('owner');
    await expect(setTemporaryPassword({ email: owner.email, reason: 'x' })).rejects.toThrow(/Owners/);
    const gone = await employee('developer', false);
    await expect(setTemporaryPassword({ email: gone.email, reason: 'x' })).rejects.toThrow(/deactivated/);
    await expect(setTemporaryPassword({ email: `nobody.${uniq()}@test.local`, reason: 'x' })).rejects.toThrow(/No employee/);
  });
});
