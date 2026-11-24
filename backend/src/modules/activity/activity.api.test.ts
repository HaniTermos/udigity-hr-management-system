/** Activity counters (TEST_DATABASE_URL only): own counts for everyone, per-employee counts for the Owner only. */
import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { app } from '../../app.js';
import { pool, query } from '../../db/pool.js';
import { config } from '../../config/index.js';

const ORIGIN = 'http://localhost:3000';
const PASSWORD = 'Password123!';
const uniq = () => `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
const cookieFrom = (res: request.Response) =>
  ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((x) => x.startsWith(`${config.session.cookieName}=`))?.split(';')[0] ?? '';

describe.skipIf(!process.env.TEST_DATABASE_URL)('activity counters', { timeout: 60_000 }, () => {
  afterAll(async () => {
    await pool.end();
  });

  async function person(role: string) {
    const email = `act.${uniq()}@test.local`;
    const { rows } = await query<{ id: string }>(`INSERT INTO employees (email, full_name, role, is_active) VALUES ($1, 'Act Person', $2, true) RETURNING id`, [email, role]);
    await query('INSERT INTO credentials (employee_id, password_hash) VALUES ($1, $2)', [rows[0].id, await bcrypt.hash(PASSWORD, 4)]);
    const s = await request(app).post('/api/auth/login').set('Origin', ORIGIN).send({ email, password: PASSWORD });
    return { id: rows[0].id, cookie: cookieFrom(s) };
  }

  it('counts only what the caller created, for today / week / month; the Owner list is refused to staff', async () => {
    const me = await person('data_entry');
    const other = await person('data_entry');
    const cat = (await query<{ id: string }>(`SELECT id FROM categories WHERE is_active LIMIT 1`)).rows[0].id;
    for (const [who, n] of [[me.id, 2], [other.id, 1]] as const) {
      for (let i = 0; i < n; i++) {
        const name = `Act Biz ${uniq()}`;
        await query(`INSERT INTO businesses (name, normalized_name, name_key, created_by, category_id) VALUES ($1, $2, $2, $3, $4)`, [name, name.toLowerCase(), who, cat]);
      }
    }
    const r = await request(app).get('/api/activity/me').set('Cookie', me.cookie).set('Origin', ORIGIN);
    expect(r.status).toBe(200);
    expect(r.body.today.businessesCreated).toBe(2);
    expect(r.body.month.businessesCreated).toBe(2);
    expect(r.body.metrics.map((m: { key: string }) => m.key)).toContain('callsLogged');

    const denied = await request(app).get('/api/activity/employees').set('Cookie', me.cookie).set('Origin', ORIGIN);
    expect(denied.status).toBe(403);
  });
});
