/** Data tools (export / import / bulk) end to end on the test DB (TEST_DATABASE_URL only). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { authenticator } from 'otplib';
import { app } from '../../app.js';
import { pool, query } from '../../db/pool.js';
import { config } from '../../config/index.js';
import { DEV_TOTP_SECRET } from '../../db/seed.js';
import { parseXlsx, toCsv } from '../../shared/sheets.js';

const hasTestDb = Boolean(process.env.TEST_DATABASE_URL);
const ORIGIN = 'http://localhost:3000';
const SEED_OWNER = 'udigity@gmail.com';
const PASSWORD = 'Password123!';
const uniq = () => `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
const cookieFrom = (res: request.Response) =>
  ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((x) => x.startsWith(`${config.session.cookieName}=`))?.split(';')[0] ?? '';

const resetFactor = () =>
  query(
    `UPDATE two_factor_factors SET last_used_step = NULL, failed_count = 0, locked_until = NULL, failed_window_started_at = NULL
      WHERE employee_id = (SELECT id FROM employees WHERE email = $1)`,
    [SEED_OWNER]
  );

describe.skipIf(!hasTestDb)('data tools: export, import, bulk', { timeout: 90_000 }, () => {
  let owner: { cookie: string; csrf: string };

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

  const post = (path: string, body?: object) =>
    request(app).post(path).set('Cookie', owner.cookie).set('Origin', ORIGIN).set('X-CSRF-Token', owner.csrf).send(body ?? {});
  const upload = (path: string, file: Buffer, name: string) =>
    request(app)
      .post(path)
      .set('Cookie', owner.cookie)
      .set('Origin', ORIGIN)
      .set('X-CSRF-Token', owner.csrf)
      .set('Content-Type', 'application/octet-stream')
      .set('X-File-Name', name)
      .send(file);

  it('export needs a fresh 2FA code, then returns a real .xlsx with the filtered rows, audited', async () => {
    await query('UPDATE sessions SET step_up_at = NULL WHERE employee_id = (SELECT id FROM employees WHERE email = $1)', [SEED_OWNER]);
    const denied = await post('/api/data/export/employees', { format: 'xlsx' });
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('STEP_UP_REQUIRED');

    await resetFactor();
    const res = await post('/api/data/export/employees', { format: 'xlsx', filters: { status: 'active' }, totpCode: authenticator.generate(DEV_TOTP_SECRET) })
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    const sheet = parseXlsx(res.body as Buffer);
    expect(sheet.headers).toContain('Email');
    expect(sheet.rows.some((r) => r.Email === SEED_OWNER)).toBe(true);
    expect(Number(res.headers['x-export-row-count'])).toBe(sheet.rows.length);
    const audit = await query(`SELECT 1 FROM audit_events WHERE event_name = 'data.exported' AND created_at > now() - interval '1 minute'`);
    expect(audit.rowCount).toBeGreaterThan(0);

    // Within 10 minutes, no code is needed again (CSV this time, every entity answers).
    for (const entity of ['businesses', 'categories', 'targets', 'work_items', 'attendance_sessions', 'follow_ups', 'deals', 'projects', 'corrections', 'calling_assignments']) {
      const r = await post(`/api/data/export/${entity}`, { format: 'csv' });
      expect(r.status, entity).toBe(200);
      expect(r.headers['content-type']).toContain('text/csv');
    }
  });

  it('import: preview reports per-row errors and writes nothing; commit creates only the valid rows', async () => {
    const good = `Imported Cat ${uniq()}`;
    const file = toCsv(
      [{ Name: good }, { Name: 'x'.repeat(81) }],
      [{ header: 'Name', value: (r: { Name: string }) => r.Name }]
    );
    const preview = await upload('/api/data/import/categories?dryRun=true', file, 'cats.csv');
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ dryRun: true, total: 2, ok: 1, failed: 1 });
    expect(preview.body.rows[1]).toMatchObject({ row: 3, ok: false });
    expect((await query('SELECT 1 FROM categories WHERE name = $1', [good])).rowCount).toBe(0);

    const commit = await upload('/api/data/import/categories?dryRun=false', file, 'cats.csv');
    expect(commit.body).toMatchObject({ dryRun: false, ok: 1, failed: 1 });
    expect((await query('SELECT 1 FROM categories WHERE name = $1', [good])).rowCount).toBe(1);
  });

  it('import employees by role name; duplicates and unknown roles are reported per row', async () => {
    const email = `imp.${uniq()}@test.local`;
    const cols = ['Full name', 'Email', 'Main role', 'Additional roles'].map((h) => ({ header: h, value: (r: Record<string, string>) => r[h] }));
    const file = toCsv(
      [
        { 'Full name': 'Imported Person', Email: email, 'Main role': 'Call Center Specialist', 'Additional roles': 'data_entry' },
        { 'Full name': 'Dup', Email: SEED_OWNER, 'Main role': 'developer', 'Additional roles': '' },
        { 'Full name': 'Bad role', Email: `x.${uniq()}@test.local`, 'Main role': 'astronaut', 'Additional roles': '' },
      ],
      cols
    );
    const r = await upload('/api/data/import/employees?dryRun=false', file, 'people.csv');
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(1);
    expect(r.body.rows[1].error).toMatch(/already used/);
    expect(r.body.rows[2].error).toMatch(/unknown role/);
    const { rows } = await query<{ role: string }>('SELECT role FROM employees WHERE email = $1', [email]);
    expect(rows[0].role).toBe('call_center');
  });

  it('categories: import sub-categories (parent on an earlier row), refuse an unknown parent, export both columns', async () => {
    const main = `Main ${uniq()}`;
    const sub = `Sub ${uniq()}`;
    const file = Buffer.from(`Name,Main category\n${main},\n${sub},${main}\nLost ${uniq()},Nowhere ${uniq()}\n`);
    const preview = await upload('/api/data/import/categories?dryRun=true', file, 'cats.csv');
    expect(preview.body).toMatchObject({ ok: 2, failed: 1 });
    const commit = await upload('/api/data/import/categories?dryRun=false', file, 'cats.csv');
    expect(commit.body).toMatchObject({ ok: 2, failed: 1 });
    const { rows } = await query<{ id: string; parent: string }>(
      'SELECT c.id, p.name AS parent FROM categories c JOIN categories p ON p.id = c.parent_id WHERE c.name = $1',
      [sub]
    );
    expect(rows[0].parent).toBe(main);

    // The list page sends the category NAME; the main category covers its sub-categories.
    const biz = `Biz ${uniq()}`;
    await query(
      `INSERT INTO businesses (name, normalized_name, name_key, created_by, category_id)
       VALUES ($1, $2, $2, (SELECT id FROM employees WHERE email = $3), $4)`,
      [biz, biz.toLowerCase(), SEED_OWNER, rows[0].id]
    );
    await query('UPDATE sessions SET step_up_at = now() WHERE employee_id = (SELECT id FROM employees WHERE email = $1)', [SEED_OWNER]);
    const csv = await post('/api/data/export/businesses', { format: 'csv', filters: { category: main } });
    expect(csv.status).toBe(200);
    const lines = csv.text.trim().split(/\r?\n/);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(biz);
    expect(lines[1]).toContain(main);
  });

  it('bulk: archive/restore targets, deactivate/reactivate categories, per-record results', async () => {
    const emp = (await query<{ id: string }>(`SELECT id FROM employees WHERE email = $1`, [SEED_OWNER])).rows[0].id;
    const t = await query<{ id: string }>(
      `INSERT INTO targets (employee_id, metric, period, target_value, start_date, end_date) VALUES ($1, 'data_entries', 'monthly', 5, '2099-01-01', '2099-01-31') RETURNING id`,
      [emp]
    );
    const a = await post('/api/data/bulk/targets', { ids: [t.rows[0].id], action: 'archive' });
    expect(a.body).toMatchObject({ total: 1, ok: 1, failed: 0 });
    expect((await query('SELECT archived_at FROM targets WHERE id = $1', [t.rows[0].id])).rows[0].archived_at).not.toBeNull();
    await post('/api/data/bulk/targets', { ids: [t.rows[0].id], action: 'restore' });
    expect((await query('SELECT archived_at FROM targets WHERE id = $1', [t.rows[0].id])).rows[0].archived_at).toBeNull();

    const catName = `Bulk ${uniq()}`;
    const cat = await query<{ id: string }>(`INSERT INTO categories (name, normalized_name) VALUES ($1, $2) RETURNING id`, [catName, catName.toLowerCase()]);
    expect((await post('/api/data/bulk/categories', { ids: [cat.rows[0].id], action: 'deactivate' })).body.ok).toBe(1);
    expect((await post('/api/data/bulk/categories', { ids: [cat.rows[0].id], action: 'activate' })).body.ok).toBe(1);
    expect((await query('SELECT is_active FROM categories WHERE id = $1', [cat.rows[0].id])).rows[0].is_active).toBe(true);
    // A main category and its sub-category together, whatever the order; the sub-category cannot come back alone.
    const sub = await query<{ id: string }>(`INSERT INTO categories (name, normalized_name, parent_id) VALUES ($1, $1, $2) RETURNING id`, [`sub ${uniq()}`, cat.rows[0].id]);
    const family = [cat.rows[0].id, sub.rows[0].id];
    expect((await post('/api/data/bulk/categories', { ids: family, action: 'deactivate' })).body.ok).toBe(2);
    expect((await post('/api/data/bulk/categories', { ids: [sub.rows[0].id], action: 'activate' })).body.failed).toBe(1);
    expect((await post('/api/data/bulk/categories', { ids: [...family].reverse(), action: 'activate' })).body.ok).toBe(2);

    const missing = await post('/api/data/bulk/targets', { ids: ['00000000-0000-4000-8000-000000000000'], action: 'archive' });
    expect(missing.body).toMatchObject({ ok: 0, failed: 1 });
    expect((await post('/api/data/bulk/targets', { ids: [t.rows[0].id], action: 'explode' })).status).toBe(400);
  });

  it('a non-Owner cannot use any data tool', async () => {
    const email = `nonowner.${uniq()}@test.local`;
    const { rows } = await query<{ id: string }>(`INSERT INTO employees (email, full_name, role, is_active) VALUES ($1, 'Plain', 'data_entry', true) RETURNING id`, [email]);
    await query('INSERT INTO credentials (employee_id, password_hash) VALUES ($1, $2)', [rows[0].id, await bcrypt.hash(PASSWORD, 4)]);
    const s = await request(app).post('/api/auth/login').set('Origin', ORIGIN).send({ email, password: PASSWORD });
    const as = (path: string) =>
      request(app).post(path).set('Cookie', cookieFrom(s)).set('Origin', ORIGIN).set('X-CSRF-Token', s.body.csrfToken).send({});
    expect((await as('/api/data/export/employees')).status).toBe(403);
    expect((await as('/api/data/bulk/targets')).status).toBe(403);
  });
});
