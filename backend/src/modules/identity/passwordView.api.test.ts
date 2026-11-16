/**
 * Viewable employee passwords (passwordView.ts, Owner decision 2026-11-16). The unit part always runs; the
 * API part needs TEST_DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { authenticator } from 'otplib';
import { app } from '../../app.js';
import { pool, query } from '../../db/pool.js';
import { config } from '../../config/index.js';
import { DEV_TOTP_SECRET } from '../../db/seed.js';
import { readViewablePassword, storeViewablePassword } from './passwordView.js';

const hasTestDb = Boolean(process.env.TEST_DATABASE_URL);
const ORIGIN = 'http://localhost:3000';
const SEED_OWNER = 'udigity@gmail.com';
const PASSWORD = 'Password123!';
const uniq = () => `${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;

/** In-memory stand-in for the three credentials columns. */
function fakeClient() {
  const row: Record<string, unknown> = {};
  return {
    row,
    async query(sql: string, params: unknown[] = []) {
      if (sql.startsWith('UPDATE credentials SET view_ciphertext = $2')) {
        Object.assign(row, { view_ciphertext: params[1], view_key_id: params[2], view_set_at: new Date() });
      } else if (sql.startsWith('UPDATE credentials SET view_ciphertext = NULL')) {
        Object.assign(row, { view_ciphertext: null, view_key_id: null, view_set_at: null });
      } else if (sql.startsWith('SELECT view_ciphertext')) {
        return { rows: [row], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    },
  };
}

describe('passwordView: encrypted copy', () => {
  const id = '11111111-1111-4111-8111-111111111111';

  it('round-trips a non-Owner password and never stores plaintext', async () => {
    const c = fakeClient();
    await storeViewablePassword(c as never, id, 'developer', 'my secret pass');
    expect(String(c.row.view_ciphertext)).not.toContain('my secret pass');
    const r = await readViewablePassword(c as never, id);
    expect(r.kind === 'ok' && r.password).toBe('my secret pass');
  });

  it('is bound to the employee: a copy moved to another row does not open', async () => {
    const c = fakeClient();
    await storeViewablePassword(c as never, id, 'developer', 'my secret pass');
    expect((await readViewablePassword(c as never, '22222222-2222-4222-8222-222222222222')).kind).toBe('unreadable');
  });

  it('never keeps a copy for an Owner', async () => {
    const c = fakeClient();
    await storeViewablePassword(c as never, id, 'developer', 'first');
    await storeViewablePassword(c as never, id, 'owner', 'second');
    expect(c.row.view_ciphertext).toBeNull();
    expect((await readViewablePassword(c as never, id)).kind).toBe('none');
  });
});

describe.skipIf(!hasTestDb)('Owner views and sets employee passwords (API)', { timeout: 60_000 }, () => {
  let owner: { cookie: string; csrf: string };

  function cookieFrom(res: request.Response): string {
    const c = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((x) => x.startsWith(`${config.session.cookieName}=`));
    return c ? c.split(';')[0] : '';
  }
  const resetFactor = () =>
    query(
      `UPDATE two_factor_factors SET last_used_step = NULL, failed_count = 0, locked_until = NULL, failed_window_started_at = NULL
        WHERE employee_id = (SELECT id FROM employees WHERE LOWER(email) = LOWER($1))`,
      [SEED_OWNER]
    );

  beforeAll(async () => {
    await resetFactor();
    const s = await request(app).post('/api/auth/login').set('Origin', ORIGIN).send({ email: SEED_OWNER, password: PASSWORD });
    const v = await request(app)
      .post('/api/auth/2fa/verify')
      .set('Cookie', cookieFrom(s))
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', s.body.csrfToken)
      .send({ token: authenticator.generate(DEV_TOTP_SECRET) });
    expect(v.status).toBe(200);
    owner = { cookie: cookieFrom(v), csrf: v.body.csrfToken };
  });
  afterAll(async () => {
    await pool.end();
  });

  async function post(path: string, employeeId: string, overrides: Record<string, string> = {}) {
    // A TOTP code is single-use per step: clear last_used_step so consecutive calls in one test can reuse it.
    await resetFactor();
    return request(app)
      .post(`/api/auth/employee-passwords/${path}`)
      .set('Cookie', owner.cookie)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', owner.csrf)
      .send({ employeeId, currentPassword: PASSWORD, token: authenticator.generate(DEV_TOTP_SECRET), ...overrides });
  }

  async function employee(role = 'developer'): Promise<{ id: string; email: string }> {
    const email = `pwview.${uniq()}@test.local`;
    const { rows } = await query<{ id: string }>(
      `INSERT INTO employees (email, full_name, role, is_active) VALUES ($1, 'View Person', $2, true) RETURNING id`,
      [email, role]
    );
    await query('INSERT INTO credentials (employee_id, password_hash) VALUES ($1, $2)', [rows[0].id, await bcrypt.hash('Old password 123!', 4)]);
    return { id: rows[0].id, email };
  }

  it('a password set before the feature is reported as not viewable', async () => {
    const emp = await employee();
    const r = await post('reveal', emp.id);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ password: null, unreadable: false });
  });

  it('set temporary → the employee signs in with it → reveal shows it; both audited', async () => {
    const emp = await employee();
    const t = await post('temporary', emp.id);
    expect(t.status).toBe(201);
    expect(t.headers['cache-control']).toBe('no-store');
    const login = await request(app).post('/api/auth/login').set('Origin', ORIGIN).send({ email: emp.email, password: t.body.password });
    expect(login.status).toBe(200);

    const r = await post('reveal', emp.id);
    expect(r.status).toBe(200);
    expect(r.body.password).toBe(t.body.password);

    const audit = await query<{ event_name: string; payload: unknown }>(
      `SELECT event_name, payload FROM audit_events WHERE entity_id = $1 AND event_name IN ('password.set_by_owner', 'password.viewed_by_owner')`,
      [emp.id]
    );
    expect(audit.rows.map((a) => a.event_name).sort()).toEqual(['password.set_by_owner', 'password.viewed_by_owner']);
    expect(JSON.stringify(audit.rows)).not.toContain(t.body.password);
  });

  it('a password the employee chooses (reset link) is viewable too', async () => {
    const emp = await employee();
    const { rows } = await query<{ id: string }>('SELECT id FROM employees WHERE id = $1', [emp.id]);
    const { tokenHash } = await import('./keys.js');
    const raw = 'a'.repeat(64);
    await query(
      `INSERT INTO security_tokens (employee_id, purpose, token_hash, expires_at) VALUES ($1, 'password_reset', $2, now() + interval '30 minutes')`,
      [rows[0].id, tokenHash('reset-token', raw)]
    );
    const done = await request(app).post('/api/auth/password-reset/complete').set('Origin', ORIGIN).send({ token: raw, newPassword: 'chosen by the employee 42' });
    expect(done.status).toBe(200);
    expect((await post('reveal', emp.id)).body.password).toBe('chosen by the employee 42');
  });

  it('refuses a wrong re-authentication, Owner targets and the caller', async () => {
    const emp = await employee();
    expect((await post('reveal', emp.id, { currentPassword: 'wrong password' })).body.code).toBe('REAUTH_FAILED');
    const other = await employee('owner');
    expect((await post('reveal', other.id)).body.code).toBe('STATE_CONFLICT');
    expect((await post('temporary', other.id)).body.code).toBe('STATE_CONFLICT');
  });

  it('confirm once: without password + code it needs a confirmation from the last 10 minutes', async () => {
    const emp = await employee();
    const bare = () =>
      request(app)
        .post('/api/auth/employee-passwords/reveal')
        .set('Cookie', owner.cookie)
        .set('Origin', ORIGIN)
        .set('X-CSRF-Token', owner.csrf)
        .send({ employeeId: emp.id });
    await query('UPDATE sessions SET step_up_at = NULL WHERE employee_id = (SELECT id FROM employees WHERE email = $1)', [SEED_OWNER]);
    const before = await bare();
    expect(before.status).toBe(403);
    expect(before.body.code).toBe('REAUTH_REQUIRED');
    expect((await post('reveal', emp.id)).status).toBe(200); // confirms (stamps step_up_at)
    expect((await bare()).status).toBe(200);
    await query(
      `UPDATE sessions SET step_up_at = now() - interval '11 minutes' WHERE employee_id = (SELECT id FROM employees WHERE email = $1)`,
      [SEED_OWNER]
    );
    expect((await bare()).body.code).toBe('REAUTH_REQUIRED');
  });

  it('a non-Owner cannot call it', async () => {
    const emp = await employee();
    const t = await post('temporary', emp.id);
    const s = await request(app).post('/api/auth/login').set('Origin', ORIGIN).send({ email: emp.email, password: t.body.password });
    const r = await request(app)
      .post('/api/auth/employee-passwords/reveal')
      .set('Cookie', cookieFrom(s))
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', s.body.csrfToken)
      .send({ employeeId: emp.id, currentPassword: t.body.password, token: '123456' });
    expect(r.status).toBe(403);
  });
});
