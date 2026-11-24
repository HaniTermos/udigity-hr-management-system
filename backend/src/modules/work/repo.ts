/**
 * MOD-work — repository (raw parameterised SQL). Owner: BE1.
 * Owned tables: targets, work_items.
 */
import type { Queryable } from '../../db/pool.js';
import { orderByClause } from '../../shared/pagination.js';
import type { CreateTargetInput, CreateWorkItemInput, TargetDto, UpdateTargetInput, UpdateWorkItemInput, WorkItemDto } from './schemas.js';

interface TargetDbRow {
  id: string;
  employee_id: string;
  employee_name?: string;
  metric: string;
  period: 'daily' | 'weekly' | 'monthly' | 'quarterly';
  target_value: string;
  current_value: string;
  start_date: string;
  end_date: string;
  territory: string | null;
  created_by?: string | null;
  created_by_name?: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

interface WorkItemDbRow {
  id: string;
  assignee_id: string;
  assignee_name?: string;
  title: string;
  description: string | null;
  status: 'open' | 'in_progress' | 'completed' | 'cancelled';
  due_date: Date | null;
  source_type: string | null;
  source_id: string | null;
  created_by?: string | null;
  created_by_name?: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

/**
 * YYYY-MM-DD of a DATE column. node-pg parses DATE as local midnight, so the local calendar fields
 * are the stored date (toISOString() would shift it a day on a server east of UTC).
 */
function dateKey(v: string | Date): string {
  if (typeof v === 'string') return v.slice(0, 10);
  const d = new Date(v);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function mapTarget(r: TargetDbRow): TargetDto {
  return {
    id: r.id,
    employeeId: r.employee_id,
    employeeName: r.employee_name,
    metric: r.metric,
    period: r.period,
    targetValue: Number(r.target_value),
    // D7: filled by the service from the actor columns (the stored column is no longer written).
    currentValue: null,
    startDate: dateKey(r.start_date),
    endDate: dateKey(r.end_date),
    territory: r.territory,
    createdById: r.created_by ?? null,
    createdBy: r.created_by_name ?? null,
    version: r.version,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

function mapWorkItem(r: WorkItemDbRow): WorkItemDto {
  return {
    id: r.id,
    assigneeId: r.assignee_id,
    assigneeName: r.assignee_name,
    title: r.title,
    description: r.description,
    status: r.status,
    dueDate: r.due_date ? r.due_date.toISOString() : null,
    sourceType: r.source_type,
    sourceId: r.source_id,
    createdById: r.created_by ?? null,
    createdBy: r.created_by_name ?? null,
    version: r.version,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

export async function insertTarget(db: Queryable, input: CreateTargetInput & { endDate: string }, createdBy: string | null = null): Promise<TargetDto> {
  const { rows } = await db.query<TargetDbRow>(
    `INSERT INTO targets
       (employee_id, metric, period, target_value, current_value, start_date, end_date, territory, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING *, (SELECT cb.full_name FROM employees cb WHERE cb.id = $9) AS created_by_name`,
    [
      input.employeeId,
      input.metric,
      input.period,
      input.targetValue,
      0, // D7: legacy column kept (additive-only schema); progress is computed, never stored.
      input.startDate,
      input.endDate,
      input.territory ?? null,
      createdBy,
    ]
  );
  return mapTarget(rows[0]);
}

export async function getTargetById(db: Queryable, id: string): Promise<TargetDto | null> {
  const { rows } = await db.query<TargetDbRow>(
    `SELECT t.*, e.full_name AS employee_name, (SELECT cb.full_name FROM employees cb WHERE cb.id = t.created_by) AS created_by_name
       FROM targets t
       LEFT JOIN employees e ON e.id = t.employee_id
      WHERE t.id = $1`,
    [id]
  );
  return rows[0] ? mapTarget(rows[0]) : null;
}

export async function updateTarget(
  db: Queryable,
  id: string,
  input: UpdateTargetInput
): Promise<{ target: TargetDto | null; conflict: boolean; currentVersion?: number }> {
  const current = await getTargetById(db, id);
  if (!current) return { target: null, conflict: false };
  if (current.version !== input.version) {
    return { target: null, conflict: true, currentVersion: current.version };
  }

  const { rows } = await db.query<TargetDbRow>(
    `UPDATE targets
        SET target_value = COALESCE($3, target_value),
            territory = COALESCE($4, territory),
            version = version + 1,
            updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND version = $2
      RETURNING *, (SELECT cb.full_name FROM employees cb WHERE cb.id = targets.created_by) AS created_by_name`,
    [
      id,
      input.version,
      input.targetValue ?? null,
      input.territory ?? null,
    ]
  );

  if (rows.length === 0) {
    const fresh = await getTargetById(db, id);
    return { target: null, conflict: true, currentVersion: fresh?.version };
  }
  return { target: mapTarget(rows[0]), conflict: false };
}

const TARGET_SORT: Record<string, string> = { startDate: 't.start_date', endDate: 't.end_date', createdAt: 't.created_at', targetValue: 't.target_value' };
const WORK_ITEM_SORT: Record<string, string> = { dueDate: 'w.due_date', createdAt: 'w.created_at', status: 'w.status', title: 'w.title' };

/**
 * C-17: an existing target for the same employee, metric and period type whose dates overlap
 * [start, end]. Serialised per (employee, metric) so two parallel creates cannot both pass.
 */
export async function findOverlappingTarget(
  db: Queryable,
  input: { employeeId: string; metric: string; period: string; startDate: string; endDate: string }
): Promise<string | null> {
  await db.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`target:${input.employeeId}:${input.metric}`]);
  const { rows } = await db.query<{ id: string }>(
    `SELECT id FROM targets
      WHERE employee_id = $1 AND metric = $2 AND period = $3 AND archived_at IS NULL
        AND start_date <= $5::date AND end_date >= $4::date
      LIMIT 1`,
    [input.employeeId, input.metric, input.period, input.startDate, input.endDate]
  );
  return rows[0]?.id ?? null;
}

export async function listTargets(
  db: Queryable,
  options: { employeeId?: string; limit?: number; offset?: number; sort?: string; order?: 'asc' | 'desc' } = {}
): Promise<{ items: TargetDto[]; total: number }> {
  // C-02: sort whitelist (unknown = 400) and a unique tie-breaker so OFFSET pages never skip or repeat rows.
  const orderBy = options.sort
    ? orderByClause({ sort: options.sort, order: options.order ?? 'desc' }, TARGET_SORT, 'startDate', 't.id')
    : 'ORDER BY t.start_date DESC, t.created_at DESC, t.id DESC';
  const params: unknown[] = [];
  // 2026-11-24: archived targets (data tools) are hidden from every list.
  const conditions: string[] = ['t.archived_at IS NULL'];

  if (options.employeeId) {
    params.push(options.employeeId);
    conditions.push(`t.employee_id = $${params.length}`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countRes = await db.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM targets t ${whereClause}`,
    params
  );
  const total = Number(countRes.rows[0]?.count ?? 0);

  const limit = options.limit ?? 50;
  const offset = options.offset ?? 0;
  params.push(limit, offset);

  const { rows } = await db.query<TargetDbRow>(
    `SELECT t.*, e.full_name AS employee_name, (SELECT cb.full_name FROM employees cb WHERE cb.id = t.created_by) AS created_by_name
       FROM targets t
       LEFT JOIN employees e ON e.id = t.employee_id
      ${whereClause}
      ${orderBy}
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );

  return { items: rows.map(mapTarget), total };
}

/** Targets whose period contains `date` (YYYY-MM-DD, company timezone); dashboard summary. */
export async function listActiveTargets(db: Queryable, date: string, limit = 20): Promise<TargetDto[]> {
  const { rows } = await db.query<TargetDbRow>(
    `SELECT t.*, e.full_name AS employee_name, (SELECT cb.full_name FROM employees cb WHERE cb.id = t.created_by) AS created_by_name
       FROM targets t
       LEFT JOIN employees e ON e.id = t.employee_id
      WHERE t.start_date <= $1::date AND t.end_date >= $1::date AND t.archived_at IS NULL
      ORDER BY t.end_date, t.created_at
      LIMIT $2`,
    [date, limit]
  );
  return rows.map(mapTarget);
}

export async function insertWorkItem(db: Queryable, input: CreateWorkItemInput, createdBy: string | null = null): Promise<WorkItemDto> {
  const { rows } = await db.query<WorkItemDbRow>(
    `INSERT INTO work_items
       (assignee_id, title, description, due_date, source_type, source_id, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *, (SELECT cb.full_name FROM employees cb WHERE cb.id = $7) AS created_by_name`,
    [
      input.assigneeId,
      input.title,
      input.description ?? null,
      input.dueDate ?? null,
      input.sourceType ?? null,
      input.sourceId ?? null,
      createdBy,
    ]
  );
  return mapWorkItem(rows[0]);
}

export async function getWorkItemById(db: Queryable, id: string): Promise<WorkItemDto | null> {
  const { rows } = await db.query<WorkItemDbRow>(
    `SELECT w.*, e.full_name AS assignee_name, (SELECT cb.full_name FROM employees cb WHERE cb.id = w.created_by) AS created_by_name
       FROM work_items w
       LEFT JOIN employees e ON e.id = w.assignee_id
      WHERE w.id = $1`,
    [id]
  );
  return rows[0] ? mapWorkItem(rows[0]) : null;
}

/** Row lock for a work-item command (R2-03): load, authorize, then update in one transaction. */
export async function lockWorkItem(db: Queryable, id: string): Promise<{ id: string; assigneeId: string } | null> {
  const { rows } = await db.query<{ id: string; assignee_id: string }>(
    'SELECT id, assignee_id FROM work_items WHERE id = $1 FOR UPDATE',
    [id]
  );
  return rows[0] ? { id: rows[0].id, assigneeId: rows[0].assignee_id } : null;
}

export async function updateWorkItem(
  db: Queryable,
  id: string,
  input: UpdateWorkItemInput
): Promise<{ workItem: WorkItemDto | null; conflict: boolean; currentVersion?: number }> {
  const current = await getWorkItemById(db, id);
  if (!current) return { workItem: null, conflict: false };
  if (current.version !== input.version) {
    return { workItem: null, conflict: true, currentVersion: current.version };
  }

  const { rows } = await db.query<WorkItemDbRow>(
    `UPDATE work_items
        SET title = COALESCE($3, title),
            description = COALESCE($4, description),
            status = COALESCE($5, status),
            due_date = CASE WHEN $6::boolean THEN $7::timestamptz ELSE due_date END,
            version = version + 1,
            updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND version = $2
      RETURNING *, (SELECT cb.full_name FROM employees cb WHERE cb.id = work_items.created_by) AS created_by_name`,
    [
      id,
      input.version,
      input.title ?? null,
      input.description ?? null,
      input.status ?? null,
      input.dueDate !== undefined,
      input.dueDate ?? null,
    ]
  );

  if (rows.length === 0) {
    const fresh = await getWorkItemById(db, id);
    return { workItem: null, conflict: true, currentVersion: fresh?.version };
  }
  return { workItem: mapWorkItem(rows[0]), conflict: false };
}

export async function listWorkItems(
  db: Queryable,
  options: { assigneeId?: string; status?: string; openOnly?: boolean; limit?: number; offset?: number; sort?: string; order?: 'asc' | 'desc' } = {}
): Promise<{ items: WorkItemDto[]; total: number }> {
  const orderBy = options.sort
    ? `${orderByClause({ sort: options.sort, order: options.order ?? 'desc' }, WORK_ITEM_SORT, 'dueDate', 'w.id')}`
    : 'ORDER BY w.due_date ASC NULLS LAST, w.created_at DESC, w.id DESC';
  const params: unknown[] = [];
  const conditions: string[] = [];

  if (options.assigneeId) {
    params.push(options.assigneeId);
    conditions.push(`w.assignee_id = $${params.length}`);
  }
  if (options.status) {
    params.push(options.status);
    conditions.push(`w.status = $${params.length}`);
  }
  if (options.openOnly) conditions.push(`w.status IN ('open', 'in_progress')`);

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countRes = await db.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM work_items w ${whereClause}`,
    params
  );
  const total = Number(countRes.rows[0]?.count ?? 0);

  const limit = options.limit ?? 50;
  const offset = options.offset ?? 0;
  params.push(limit, offset);

  const { rows } = await db.query<WorkItemDbRow>(
    `SELECT w.*, e.full_name AS assignee_name, (SELECT cb.full_name FROM employees cb WHERE cb.id = w.created_by) AS created_by_name
       FROM work_items w
       LEFT JOIN employees e ON e.id = w.assignee_id
      ${whereClause}
      ${orderBy}
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );

  return { items: rows.map(mapWorkItem), total };
}
