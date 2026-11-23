/**
 * Automatic records (2026-11-24, migration 999_staff_zzzz_recurring_rules). The Owner defines rules; the worker job
 * `datatools.recurring` (hourly) creates the due records with the system actor, through the same rules as a manual
 * create (createTargetIn / createWorkItemIn). Each (rule, date) runs at most once (recurring_runs primary key), so a
 * retry or a second worker never doubles a record.
 *
 *   target rule     template {employeeId, metric, period, targetValue, territory?}; runs at the start of each period
 *                   (daily / weekly Monday / monthly 1st / quarterly) and creates that period's target.
 *   work_item rule  template {assigneeId, title, description?, dueInDays}; frequency daily, weekly (weekday 1=Mon..7),
 *                   or monthly (monthDay 1..28); creates the item with due = run date + dueInDays.
 */
import { z } from 'zod';
import type { Queryable } from '../../db/pool.js';
import { HttpError, isHttpError } from '../../shared/errors.js';
import { safeString } from '../../shared/validation.js';
import { audit, type CommandContext } from '../../shared/tx.js';
import { addDays, workDateOf } from '../attendance/time.js';
import { companyTimezone } from '../platform/service.js';
import { createTargetIn, createWorkItemIn } from '../work/service.js';
import { CreateTargetSchema, CreateWorkItemSchema } from '../work/schemas.js';

const TargetTemplate = CreateTargetSchema.omit({ startDate: true, endDate: true });
const WorkItemTemplate = z
  .object({
    assigneeId: safeString().uuid(),
    title: safeString().min(1).max(200),
    description: safeString().max(2000).optional(),
    dueInDays: z.number().int().min(0).max(365).default(0),
  })
  .strict();

export const RecurringRuleSchema = z.discriminatedUnion('entity', [
  z.object({
    entity: z.literal('target'),
    name: safeString().trim().min(1).max(120),
    template: TargetTemplate,
    active: z.boolean().default(true),
  }),
  z.object({
    entity: z.literal('work_item'),
    name: safeString().trim().min(1).max(120),
    template: WorkItemTemplate,
    frequency: z.enum(['daily', 'weekly', 'monthly']),
    weekday: z.number().int().min(1).max(7).optional(),
    monthDay: z.number().int().min(1).max(28).optional(),
    active: z.boolean().default(true),
  }),
]);
export type RecurringRuleInput = z.infer<typeof RecurringRuleSchema>;

export const RecurringPatchSchema = z
  .object({ version: z.number().int().positive(), active: z.boolean().optional(), archived: z.boolean().optional(), name: safeString().trim().min(1).max(120).optional() })
  .strict();

type Freq = 'daily' | 'weekly' | 'monthly' | 'quarterly';
interface RuleRow {
  id: string;
  name: string;
  entity: 'target' | 'work_item';
  template: Record<string, unknown>;
  frequency: Freq;
  weekday: number | null;
  month_day: number | null;
  next_run_on: string;
  last_run_on: string | null;
  active: boolean;
  archived_at: Date | null;
  version: number;
  created_at: Date;
}

/** pg returns DATE as a local-midnight Date: format with local getters (toISOString would shift the day). */
const ds = (v: unknown): string => {
  if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  return String(v).slice(0, 10);
};
const isoWeekday = (d: string) => ((new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7) + 1; // 1 = Monday
const ym = (d: string) => ({ y: Number(d.slice(0, 4)), m: Number(d.slice(5, 7)) });
const dateOf = (y: number, m: number, day: number) => new Date(Date.UTC(y, m - 1, day)).toISOString().slice(0, 10);

/** First run date on or after `from` for the rule's schedule. Pure; exported for tests. */
export function firstRunOnOrAfter(from: string, freq: Freq, weekday?: number | null, monthDay?: number | null): string {
  switch (freq) {
    case 'daily':
      return from;
    case 'weekly': {
      const wd = weekday ?? 1;
      return addDays(from, (wd - isoWeekday(from) + 7) % 7);
    }
    case 'monthly': {
      const { y, m } = ym(from);
      const md = monthDay ?? 1;
      const cand = dateOf(y, m, md);
      return cand >= from ? cand : dateOf(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, md);
    }
    case 'quarterly': {
      const { y, m } = ym(from);
      const qStart = Math.floor((m - 1) / 3) * 3 + 1;
      const cand = dateOf(y, qStart, 1);
      if (cand >= from) return cand;
      const next = qStart + 3;
      return next > 12 ? dateOf(y + 1, 1, 1) : dateOf(y, next, 1);
    }
  }
}

/** Next run strictly after `run`. */
export function nextRunAfter(run: string, freq: Freq, weekday?: number | null, monthDay?: number | null): string {
  return firstRunOnOrAfter(addDays(run, 1), freq, weekday, monthDay);
}

function toDto(r: RuleRow) {
  return {
    id: r.id,
    name: r.name,
    entity: r.entity,
    template: r.template,
    frequency: r.frequency,
    weekday: r.weekday,
    monthDay: r.month_day,
    nextRunOn: ds(r.next_run_on),
    lastRunOn: r.last_run_on ? ds(r.last_run_on) : null,
    active: r.active,
    archived: Boolean(r.archived_at),
    version: r.version,
    createdAt: r.created_at,
  };
}

async function today(db: Queryable): Promise<string> {
  return workDateOf(new Date(), await companyTimezone(db));
}

export async function listRules(db: Queryable, includeArchived = false) {
  const { rows } = await db.query<RuleRow>(
    `SELECT r.*, (SELECT count(*) FROM recurring_runs x WHERE x.rule_id = r.id AND x.outcome = 'created')::int AS runs
       FROM recurring_rules r ${includeArchived ? '' : 'WHERE r.archived_at IS NULL'} ORDER BY r.created_at DESC`
  );
  return { items: rows.map((r) => ({ ...toDto(r), createdCount: (r as unknown as { runs: number }).runs })), total: rows.length };
}

async function assertActiveEmployee(db: Queryable, id: string, field: string) {
  const { rowCount } = await db.query('SELECT 1 FROM employees WHERE id = $1 AND is_active AND deleted_at IS NULL', [id]);
  if (!rowCount) throw new HttpError(400, 'VALIDATION_ERROR', 'Choose an active employee', { [field]: ['Choose an active employee'] });
}

export async function createRule(ctx: CommandContext, input: RecurringRuleInput) {
  const freq: Freq = input.entity === 'target' ? (input.template.period as Freq) : input.frequency;
  const weekday = input.entity === 'work_item' ? (input.weekday ?? (freq === 'weekly' ? 1 : null)) : null;
  const monthDay = input.entity === 'work_item' ? (input.monthDay ?? (freq === 'monthly' ? 1 : null)) : null;
  await assertActiveEmployee(ctx.tx, input.entity === 'target' ? input.template.employeeId : input.template.assigneeId, 'template');
  // Weekly targets start on Mondays; every other period on its first day.
  const next = firstRunOnOrAfter(await today(ctx.tx), freq, input.entity === 'target' && freq === 'weekly' ? 1 : weekday, input.entity === 'target' ? 1 : monthDay);
  const { rows } = await ctx.tx.query<RuleRow>(
    `INSERT INTO recurring_rules (name, entity, template, frequency, weekday, month_day, next_run_on, active, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
    [input.name, input.entity, JSON.stringify(input.template), freq, weekday, monthDay, next, input.active, ctx.actor.kind === 'employee' ? ctx.actor.employeeId : null]
  );
  await audit(ctx, { eventName: 'recurring_rule.created', entityType: 'recurring_rule', entityId: rows[0].id, after: { name: input.name, entity: input.entity, frequency: freq } });
  return toDto(rows[0]);
}

export async function updateRule(ctx: CommandContext, id: string, patch: z.infer<typeof RecurringPatchSchema>) {
  const { rows } = await ctx.tx.query<RuleRow>(
    `UPDATE recurring_rules SET
       active = COALESCE($3, active),
       name = COALESCE($4, name),
       archived_at = CASE WHEN $5::boolean IS NULL THEN archived_at WHEN $5 THEN COALESCE(archived_at, CURRENT_TIMESTAMP) ELSE NULL END,
       version = version + 1, updated_at = CURRENT_TIMESTAMP
     WHERE id = $1 AND version = $2 RETURNING *`,
    [id, patch.version, patch.active ?? null, patch.name ?? null, patch.archived ?? null]
  );
  if (!rows[0]) {
    const exists = await ctx.tx.query('SELECT 1 FROM recurring_rules WHERE id = $1', [id]);
    throw exists.rowCount ? new HttpError(409, 'VERSION_CONFLICT', 'Changed by someone else; reload') : new HttpError(404, 'NOT_FOUND', 'Rule not found');
  }
  await audit(ctx, { eventName: 'recurring_rule.updated', entityType: 'recurring_rule', entityId: id, after: { active: rows[0].active, archived: Boolean(rows[0].archived_at) } });
  return toDto(rows[0]);
}

/** Job body: runs every due rule once per date (catches up missed dates, at most 31 per rule per pass). */
export async function runDueRules(ctx: CommandContext): Promise<{ created: number; skipped: number; failed: number }> {
  const now = await today(ctx.tx);
  const stats = { created: 0, skipped: 0, failed: 0 };
  const { rows } = await ctx.tx.query<RuleRow>(
    `SELECT * FROM recurring_rules WHERE active AND archived_at IS NULL AND next_run_on <= $1::date ORDER BY next_run_on FOR UPDATE SKIP LOCKED`,
    [now]
  );
  for (const rule of rows) {
    let run = ds(rule.next_run_on);
    for (let guard = 0; run <= now && guard < 31; guard++) {
      await ctx.tx.query('SAVEPOINT recurring_run');
      let outcome: 'created' | 'skipped' | 'failed' = 'created';
      let detail: string | null = null;
      let createdId: string | null = null;
      try {
        const done = await ctx.tx.query('SELECT 1 FROM recurring_runs WHERE rule_id = $1 AND run_on = $2', [rule.id, run]);
        if (done.rowCount) {
          outcome = 'skipped';
          detail = 'already ran';
        } else if (rule.entity === 'target') {
          const t = TargetTemplate.parse(rule.template);
          createdId = (await createTargetIn(ctx, CreateTargetSchema.parse({ ...t, startDate: run }))).id;
        } else {
          const w = WorkItemTemplate.parse(rule.template);
          createdId = (
            await createWorkItemIn(
              ctx,
              CreateWorkItemSchema.parse({ assigneeId: w.assigneeId, title: w.title, description: w.description, dueDate: addDays(run, w.dueInDays), sourceType: 'recurring_rule', sourceId: rule.id })
            )
          ).id;
        }
      } catch (err) {
        await ctx.tx.query('ROLLBACK TO SAVEPOINT recurring_run');
        const msg = isHttpError(err) || err instanceof Error ? err.message : 'failed';
        // A target for that period already exists (made by hand): that period is simply covered.
        outcome = isHttpError(err) && err.code === 'CONFLICT_DUPLICATE' ? 'skipped' : 'failed';
        detail = msg.slice(0, 500);
      }
      if (outcome !== 'skipped' || detail !== 'already ran') {
        await ctx.tx.query(
          `INSERT INTO recurring_runs (rule_id, run_on, created_entity_id, outcome, detail) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
          [rule.id, run, createdId, outcome, detail]
        );
      }
      await ctx.tx.query('RELEASE SAVEPOINT recurring_run');
      stats[outcome]++;
      run = nextRunAfter(run, rule.frequency, rule.entity === 'target' && rule.frequency === 'weekly' ? 1 : rule.weekday, rule.entity === 'target' ? 1 : rule.month_day);
    }
    await ctx.tx.query(
      'UPDATE recurring_rules SET next_run_on = $2, last_run_on = $3, updated_at = CURRENT_TIMESTAMP WHERE id = $1',
      [rule.id, run, now]
    );
  }
  return stats;
}
