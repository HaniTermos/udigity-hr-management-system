/**
 * Multi-role employees (999_staff_roles_multi) end to end on the test DB (TEST_DATABASE_URL only):
 * the Owner gives an employee several roles, the employee gets the union of their access, the Owner role is
 * never combined, role changes end sessions, and lookups/filters "by role" see additional roles.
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
import { activeEmployeesByRole } from './service.js';

const hasTestDb = Boolean(process.env.TEST_DATABASE_URL);
const ORIGIN = 'http://localhost:3000';
const SEED_OWNER = 'udigity@gmail.com';
const PASSWORD = 'Password123!';
const uniq = () => `${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;

type Agent = { cookie: string; csrf: string };

function cookieFrom(res: request.Response): string {
  const c = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((x) => x.startsWith(`${config.session.cookieName}=`));
  return c ? c.split(';')[0] : '';
}

async function signIn(email: string, password = PASSWORD): Promise<Agent> {
  const s = await request(app).post('/api/auth/login').set('Origin', ORIGIN).send({ email, password });
  expect(s.status).toBe(200);
  return { cookie: cookieFrom(s), csrf: s.body.csrfToken };
}

function call(a: Agent, method: 'get' | 'post' | 'patch', path: string, body?: unknown) {
  const r = request(app)[method](path).set('Cookie', a.cookie).set('Origin', ORIGIN).set('X-CSRF-Token', a.csrf);
  if (method !== 'get') r.set('Idempotency-Key', randomUUID());
  return body === undefined ? r : r.send(body as object);
}

describe.skipIf(!hasTestDb)('multi-role employees', { timeout: 60_000 }, () => {
  let owner: Agent;

  beforeAll(async () => {
    await query(
      `UPDATE two_factor_factors SET last_used_step = NULL, failed_count = 0, locked_until = NULL, failed_window_started_at = NULL
        WHERE employee_id = (SELECT id FROM employees WHERE LOWER(email) = LOWER($1))`,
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
  });
  afterAll(async () => {
    await pool.end();
  });

  /** Created through the API (Owner), then given a known password so it can sign in. */
  async function createVia(role: string, additionalRoles?: string[]) {
    const email = `multi.${uniq()}@test.local`;
    const r = await call(owner, 'post', '/api/employees', { email, fullName: 'Multi Role', role, ...(additionalRoles ? { additionalRoles } : {}) });
    return { r, email };
  }
  async function withPassword(id: string) {
    await query(
      `INSERT INTO credentials (employee_id, password_hash) VALUES ($1, $2)
       ON CONFLICT (employee_id) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
      [id, await bcrypt.hash(PASSWORD, 4)]
    );
  }

  it('creates an employee with a main role and an additional role', async () => {
    const { r } = await createVia('call_center', ['data_entry']);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ role: 'call_center', additionalRoles: ['data_entry'], roles: ['call_center', 'data_entry'] });
  });

  it('the employee gets the union: Call Center routes AND Data Entry routes; /me lists both roles', async () => {
    const { r, email } = await createVia('call_center', ['data_entry']);
    await withPassword(r.body.id);
    const a = await signIn(email);

    const me = await call(a, 'get', '/api/auth/me');
    expect(me.body.user.roles).toEqual(['call_center', 'data_entry']);
    expect(me.body.capabilities).toEqual(expect.arrayContaining(['calling.queue.read', 'business.create', 'correction.review']));

    expect((await call(a, 'get', '/api/calling/queue')).status).toBe(200); // Call Center
    expect((await call(a, 'post', '/api/businesses', {})).status).not.toBe(403); // Data Entry (400: empty body)
    expect((await call(a, 'get', '/api/projects')).status).toBe(403); // neither role
  });

  it('the Owner role is never combined', async () => {
    expect((await createVia('owner', ['data_entry'])).r.status).toBe(400);
    expect((await createVia('data_entry', ['owner'])).r.status).toBe(400);
  });

  it('changing the additional roles ends the sessions; the next sign-in has the new access', async () => {
    const { r, email } = await createVia('data_entry');
    await withPassword(r.body.id);
    const a = await signIn(email);
    expect((await call(a, 'get', '/api/calling/queue')).status).toBe(403);

    const upd = await call(owner, 'patch', `/api/employees/${r.body.id}`, { version: r.body.version, additionalRoles: ['call_center'] });
    expect(upd.status).toBe(200);
    expect(upd.body.additionalRoles).toEqual(['call_center']);
    expect((await call(a, 'get', '/api/auth/me')).status).toBe(401);

    const b = await signIn(email);
    expect((await call(b, 'get', '/api/calling/queue')).status).toBe(200);

    const audit = await query(`SELECT 1 FROM audit_events WHERE event_name = 'account.role_changed' AND entity_id = $1`, [r.body.id]);
    expect(audit.rowCount).toBe(1);
  });

  it('promoting to Owner drops the additional roles', async () => {
    const { r } = await createVia('developer', ['call_center']);
    const upd = await call(owner, 'patch', `/api/employees/${r.body.id}`, { version: r.body.version, role: 'owner' });
    expect(upd.status).toBe(200);
    expect(upd.body.additionalRoles).toEqual([]);
    const left = await query('SELECT 1 FROM employee_roles WHERE employee_id = $1', [r.body.id]);
    expect(left.rowCount).toBe(0);
  });

  it('lookups and filters by role see additional roles', async () => {
    const { r } = await createVia('data_entry', ['developer']);
    const devs = await activeEmployeesByRole(pool, 'developer');
    expect(devs.map((d) => d.id)).toContain(r.body.id);
    const list = await call(owner, 'get', `/api/employees?role=developer&pageSize=100&q=${encodeURIComponent(r.body.email)}`);
    expect(list.status).toBe(200);
    expect(list.body.items.map((e: { id: string }) => e.id)).toContain(r.body.id);
  });
});
