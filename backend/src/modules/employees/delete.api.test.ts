/**
 * Owner deletes an employee account (smart delete, migration 999_staff_z_employee_delete). TEST_DATABASE_URL only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import { authenticator } from 'otplib';
import { app } from '../../app.js';
import { pool, query } from '../../db/pool.js';
import { config } from '../../config/index.js';
import { DEV_TOTP_SECRET } from '../../db/seed.js';

const hasTestDb = Boolean(process.env.TEST_DATABASE_URL);
const ORIGIN = 'http://localhost:3000';
const SEED_OWNER = 'udigity@gmail.com';
const PASSWORD = 'Password123!';
const uniq = () => `${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
type Agent = { cookie: string; csrf: string };

const cookieFrom = (res: request.Response) =>
  ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((x) => x.startsWith(`${config.session.cookieName}=`))?.split(';')[0] ?? '';

describe.skipIf(!hasTestDb)('Owner deletes an employee account', { timeout: 60_000 }, () => {
  let owner: Agent;
  let ownerId: string;

  beforeAll(async () => {
    await query(
      `UPDATE two_factor_factors SET last_used_step = NULL, failed_count = 0, locked_until = NULL, failed_window_started_at = NULL
        WHERE employee_id = (SELECT id FROM employees WHERE email = $1)`,
      [SEED_OWNER]
    );
    const s = await request(app).post('/api/auth/login').set('Origin', ORIGIN).send({ email: SEED_OWNER, password: PASSWORD });
    const v = await request(app)
      .post('/api/auth/2fa/verify')
      .set('Cookie', cookieFrom(s))
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', s.body.csrfToken)
      .send({ token: authenticator.generate(DEV_TOTP_SECRET) });
    expect(v.status).toBe(200);
    owner = { cookie: cookieFrom(v), csrf: v.body.csrfToken };
    ownerId = (await query<{ id: string }>('SELECT id FROM employees WHERE email = $1', [SEED_OWNER])).rows[0].id;
  });
  afterAll(async () => {
    await pool.end();
  });

  const call = (method: 'get' | 'post' | 'delete' | 'patch', path: string, body?: object) => {
    const r = request(app)[method](path).set('Cookie', owner.cookie).set('Origin', ORIGIN).set('X-CSRF-Token', owner.csrf);
    if (method === 'post') r.set('Idempotency-Key', randomUUID());
    return body ? r.send(body) : r;
  };

  async function invited(fullName = 'Delete Me') {
    const email = `del.${uniq()}@test.local`;
    const r = await call('post', '/api/employees', { email, fullName, role: 'call_center', additionalRoles: ['data_entry'] });
    expect(r.status).toBe(201);
    return { id: r.body.id as string, email, version: r.body.version as number, fullName };
  }

  it('no work history: the account is removed completely and the email is free again', async () => {
    const e = await invited();
    const r = await call('delete', `/api/employees/${e.id}`, { version: e.version, confirmName: '  delete   me ' });
    expect(r.status).toBe(200);
    expect(r.body.mode).toBe('removed');
    expect((await query('SELECT 1 FROM employees WHERE id = $1', [e.id])).rowCount).toBe(0);
    expect((await query('SELECT 1 FROM employee_roles WHERE employee_id = $1', [e.id])).rowCount).toBe(0);
    const audit = await query<{ payload: { mode: string } }>(`SELECT payload FROM audit_events WHERE event_name = 'employee.deleted' AND entity_id = $1`, [e.id]);
    expect(audit.rows[0].payload.mode).toBe('removed');
    expect((await call('post', '/api/employees', { email: e.email, fullName: 'Again', role: 'developer' })).status).toBe(201);
  });

  it('with work history: personal data erased, row kept, signed out, hidden, never reactivated', async () => {
    const e = await invited('History Person');
    await query('INSERT INTO credentials (employee_id, password_hash) VALUES ($1, $2)', [e.id, await bcrypt.hash(PASSWORD, 4)]);
    const login = await request(app).post('/api/auth/login').set('Origin', ORIGIN).send({ email: e.email, password: PASSWORD });
    expect(login.status).toBe(200); // the sign-in itself is history (audit actor)

    const r = await call('delete', `/api/employees/${e.id}`, { version: e.version, confirmName: 'History Person' });
    expect(r.status).toBe(200);
    expect(r.body.mode).toBe('anonymized');

    const row = (await query<{ full_name: string; email: string; is_active: boolean; deleted_at: Date | null; phone: string | null }>(
      'SELECT full_name, email, is_active, deleted_at, phone FROM employees WHERE id = $1', [e.id])).rows[0];
    expect(row).toMatchObject({ full_name: 'Deleted employee', is_active: false, phone: null });
    expect(row.email).not.toBe(e.email);
    expect(row.deleted_at).not.toBeNull();
    // The password row stays (the app never deletes it) but its hash no longer matches anything.
    const cred = await query<{ password_hash: string; view_ciphertext: string | null }>(
      'SELECT password_hash, view_ciphertext FROM credentials WHERE employee_id = $1', [e.id]);
    expect(await bcrypt.compare(PASSWORD, cred.rows[0].password_hash)).toBe(false);
    expect(cred.rows[0].view_ciphertext).toBeNull();
    expect((await request(app).get('/api/auth/me').set('Cookie', cookieFrom(login))).status).toBe(401);
    expect((await request(app).post('/api/auth/login').set('Origin', ORIGIN).send({ email: e.email, password: PASSWORD })).status).toBe(401);

    const list = await call('get', `/api/employees?pageSize=100&q=${encodeURIComponent('Deleted employee')}`);
    expect(list.body.items.map((x: { id: string }) => x.id)).not.toContain(e.id);
    const cur = (await query<{ version: number }>('SELECT version FROM employees WHERE id = $1', [e.id])).rows[0].version;
    expect((await call('patch', `/api/employees/${e.id}/status`, { isActive: true, version: cur })).status).toBe(404);
    expect((await call('delete', `/api/employees/${e.id}`, { version: cur, confirmName: 'Deleted employee' })).status).toBe(404);
  });

  it('refuses a wrong name, a stale version and the caller themself', async () => {
    const e = await invited('Careful Name');
    expect((await call('delete', `/api/employees/${e.id}`, { version: e.version, confirmName: 'Someone Else' })).status).toBe(400);
    expect((await call('delete', `/api/employees/${e.id}`, { version: e.version + 5, confirmName: 'Careful Name' })).status).toBe(409);
    const self = await query<{ version: number; full_name: string }>('SELECT version, full_name FROM employees WHERE id = $1', [ownerId]);
    const r = await call('delete', `/api/employees/${ownerId}`, { version: self.rows[0].version, confirmName: self.rows[0].full_name });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('CANNOT_DEACTIVATE_SELF');
  });

  it('a non-Owner cannot delete', async () => {
    const e = await invited('Target Person');
    const other = await invited('Plain Agent');
    await query('INSERT INTO credentials (employee_id, password_hash) VALUES ($1, $2)', [other.id, await bcrypt.hash(PASSWORD, 4)]);
    const s = await request(app).post('/api/auth/login').set('Origin', ORIGIN).send({ email: other.email, password: PASSWORD });
    const r = await request(app)
      .delete(`/api/employees/${e.id}`)
      .set('Cookie', cookieFrom(s))
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', s.body.csrfToken)
      .send({ version: e.version, confirmName: 'Target Person' });
    expect(r.status).toBe(403);
  });
});
