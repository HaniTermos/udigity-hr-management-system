/** Automatic records: schedule maths (always) and the rule job on the test DB (TEST_DATABASE_URL only). */
import { afterAll, describe, expect, it } from 'vitest';
import { pool, query } from '../../db/pool.js';
import { runSystemCommand } from '../../shared/tx.js';
import { firstRunOnOrAfter, nextRunAfter, runDueRules } from './recurring.js';

describe('recurring schedule maths', () => {
  it('first run on or after a date', () => {
    expect(firstRunOnOrAfter('2026-11-24', 'daily')).toBe('2026-11-24');
    expect(firstRunOnOrAfter('2026-11-24', 'weekly', 1)).toBe('2026-11-30'); // 24 Nov 2026 is a Tuesday
    expect(firstRunOnOrAfter('2026-11-24', 'weekly', 2)).toBe('2026-11-24');
    expect(firstRunOnOrAfter('2026-11-24', 'monthly', null, 1)).toBe('2026-12-01');
    expect(firstRunOnOrAfter('2026-12-15', 'monthly', null, 10)).toBe('2027-01-10');
    expect(firstRunOnOrAfter('2026-11-24', 'quarterly')).toBe('2027-01-01');
    expect(firstRunOnOrAfter('2026-10-01', 'quarterly')).toBe('2026-10-01');
  });
  it('next run strictly after', () => {
    expect(nextRunAfter('2026-11-30', 'weekly', 1)).toBe('2026-12-07');
    expect(nextRunAfter('2026-12-01', 'monthly', null, 1)).toBe('2027-01-01');
    expect(nextRunAfter('2026-12-31', 'daily')).toBe('2027-01-01');
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)('recurring rules job', { timeout: 60_000 }, () => {
  afterAll(async () => {
    await pool.end();
  });

  it('creates the due work item once per date, catches up missed days, never doubles on a re-run', async () => {
    const emp = (await query<{ id: string }>(`SELECT id FROM employees WHERE role = 'owner' AND is_active LIMIT 1`)).rows[0].id;
    const title = `Daily check ${Date.now()}`;
    const { rows } = await query<{ id: string }>(
      `INSERT INTO recurring_rules (name, entity, template, frequency, next_run_on)
       VALUES ('test', 'work_item', $1, 'daily', CURRENT_DATE - 2) RETURNING id`,
      [JSON.stringify({ assigneeId: emp, title, dueInDays: 1 })]
    );
    await runSystemCommand('test', (ctx) => runDueRules(ctx));
    await runSystemCommand('test', (ctx) => runDueRules(ctx));
    const items = await query('SELECT 1 FROM work_items WHERE title = $1', [title]);
    expect(items.rowCount).toBe(3); // the day before yesterday, yesterday, today
    const rule = await query<{ next_run_on: Date }>(`SELECT next_run_on FROM recurring_rules WHERE id = $1`, [rows[0].id]);
    expect(new Date(rule.rows[0].next_run_on).getTime()).toBeGreaterThan(Date.now() - 86_400_000);
    const runs = await query(`SELECT 1 FROM recurring_runs WHERE rule_id = $1 AND outcome = 'created'`, [rows[0].id]);
    expect(runs.rowCount).toBe(3);
  });

  it('a paused or archived rule creates nothing', async () => {
    const emp = (await query<{ id: string }>(`SELECT id FROM employees WHERE role = 'owner' AND is_active LIMIT 1`)).rows[0].id;
    const title = `Paused ${Date.now()}`;
    await query(
      `INSERT INTO recurring_rules (name, entity, template, frequency, next_run_on, active) VALUES ('p', 'work_item', $1, 'daily', CURRENT_DATE, false)`,
      [JSON.stringify({ assigneeId: emp, title, dueInDays: 0 })]
    );
    await runSystemCommand('test', (ctx) => runDueRules(ctx));
    expect((await query('SELECT 1 FROM work_items WHERE title = $1', [title])).rowCount).toBe(0);
  });
});
