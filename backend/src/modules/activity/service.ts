/**
 * MOD-activity (2026-11-24): "what did I do" counters.
 *   GET /api/activity/me        every role: the caller's own counts for today / this week / this month (company
 *                               timezone). Only rows the caller authored are counted, so nobody learns anything
 *                               about other people's work.
 *   GET /api/activity/employees Owner only (employee.list): the same counts per employee for a chosen period.
 * Counting rules: a business counts for its creator; a call for the agent who logged it; a follow-up / meeting /
 * correction request for whoever created it; a resolved correction for its resolver; a deal for the agent whose
 * Accepted call created it; a task for whoever completed it; a working day when the person checked in.
 */
import type { Queryable } from '../../db/pool.js';
import { addDays, workDateOf, zonedToUtc } from '../attendance/time.js';
import { companyTimezone } from '../platform/service.js';

export const METRICS = [
  { key: 'businessesCreated', label: 'Businesses added', sql: `SELECT created_by AS emp, count(*) FROM businesses WHERE created_at >= $1 AND created_at < $2 GROUP BY 1` },
  { key: 'callsLogged', label: 'Calls logged', sql: `SELECT agent_id AS emp, count(*) FROM call_attempts WHERE attempted_at >= $1 AND attempted_at < $2 GROUP BY 1` },
  { key: 'followUpsCreated', label: 'Follow-ups scheduled', sql: `SELECT created_by AS emp, count(*) FROM follow_ups WHERE created_at >= $1 AND created_at < $2 GROUP BY 1` },
  { key: 'dealsAccepted', label: 'Deals won (accepted calls)', sql: `SELECT accepted_by_id AS emp, count(*) FROM deals WHERE created_at >= $1 AND created_at < $2 GROUP BY 1` },
  { key: 'meetingsCreated', label: 'Meetings scheduled', sql: `SELECT created_by_id AS emp, count(*) FROM meetings WHERE created_at >= $1 AND created_at < $2 GROUP BY 1` },
  { key: 'correctionsSubmitted', label: 'Corrections requested', sql: `SELECT requested_by AS emp, count(*) FROM data_correction_requests WHERE created_at >= $1 AND created_at < $2 GROUP BY 1` },
  { key: 'correctionsResolved', label: 'Corrections resolved', sql: `SELECT resolved_by AS emp, count(*) FROM data_correction_requests WHERE resolved_at >= $1 AND resolved_at < $2 AND resolved_by IS NOT NULL GROUP BY 1` },
  { key: 'tasksCompleted', label: 'Tasks completed', sql: `SELECT completed_by_id AS emp, count(*) FROM tasks WHERE completed_at >= $1 AND completed_at < $2 AND completed_by_id IS NOT NULL GROUP BY 1` },
  { key: 'daysPresent', label: 'Days checked in', sql: `SELECT employee_id AS emp, count(DISTINCT work_date) FROM attendance_sessions WHERE check_in_at >= $1 AND check_in_at < $2 GROUP BY 1` },
] as const;
export type MetricKey = (typeof METRICS)[number]['key'];
export type Counts = Record<MetricKey, number>;

const zero = (): Counts => Object.fromEntries(METRICS.map((m) => [m.key, 0])) as Counts;

/** Counts per employee in [from, to). With `employeeId`, only that person's rows are read. */
async function countsBetween(db: Queryable, from: Date, to: Date, employeeId?: string): Promise<Map<string, Counts>> {
  const out = new Map<string, Counts>();
  for (const m of METRICS) {
    const sql = employeeId ? `SELECT * FROM (${m.sql}) x WHERE x.emp = $3` : m.sql;
    const { rows } = await db.query<{ emp: string | null; count: string }>(sql, employeeId ? [from, to, employeeId] : [from, to]);
    for (const r of rows) {
      if (!r.emp) continue;
      const c = out.get(r.emp) ?? zero();
      c[m.key] = Number(r.count);
      out.set(r.emp, c);
    }
  }
  return out;
}

const isoWeekday = (d: string) => ((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

/** Company-time bounds: today, this week (from Monday), this month. */
async function periods(db: Queryable) {
  const tz = await companyTimezone(db);
  const today = workDateOf(new Date(), tz);
  const at = (d: string) => (tz ? zonedToUtc(d, '00:00', tz) : new Date(`${d}T00:00:00Z`));
  const tomorrow = at(addDays(today, 1));
  return {
    today: { from: at(today), to: tomorrow },
    week: { from: at(addDays(today, 1 - isoWeekday(today))), to: tomorrow },
    month: { from: at(`${today.slice(0, 8)}01`), to: tomorrow },
    date: today,
  };
}

export async function myActivity(db: Queryable, employeeId: string) {
  const p = await periods(db);
  const [today, week, month] = await Promise.all([
    countsBetween(db, p.today.from, p.today.to, employeeId),
    countsBetween(db, p.week.from, p.week.to, employeeId),
    countsBetween(db, p.month.from, p.month.to, employeeId),
  ]);
  return {
    date: p.date,
    metrics: METRICS.map((m) => ({ key: m.key, label: m.label })),
    today: today.get(employeeId) ?? zero(),
    week: week.get(employeeId) ?? zero(),
    month: month.get(employeeId) ?? zero(),
  };
}

/** Owner: per active employee for `period` (today | week | month) or a custom from/to (YYYY-MM-DD, inclusive). */
export async function employeesActivity(db: Queryable, q: { period?: string; from?: string; to?: string }) {
  const p = await periods(db);
  let from: Date;
  let to: Date;
  if (q.from && q.to) {
    const tz = await companyTimezone(db);
    from = tz ? zonedToUtc(q.from, '00:00', tz) : new Date(`${q.from}T00:00:00Z`);
    to = tz ? zonedToUtc(addDays(q.to, 1), '00:00', tz) : new Date(`${addDays(q.to, 1)}T00:00:00Z`);
  } else {
    const chosen = q.period === 'today' ? p.today : q.period === 'week' ? p.week : p.month;
    ({ from, to } = chosen);
  }
  const counts = await countsBetween(db, from, to);
  const { rows } = await db.query<{ id: string; full_name: string; role: string }>(
    `SELECT id, full_name, role FROM employees WHERE is_active AND deleted_at IS NULL ORDER BY full_name`
  );
  const items = rows.map((e) => ({ employeeId: e.id, fullName: e.full_name, role: e.role, ...(counts.get(e.id) ?? zero()) }));
  const totals = zero();
  for (const it of items) for (const m of METRICS) totals[m.key] += it[m.key];
  return { from: from.toISOString(), to: to.toISOString(), metrics: METRICS.map((m) => ({ key: m.key, label: m.label })), items, totals, total: items.length };
}
