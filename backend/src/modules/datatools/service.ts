/**
 * MOD-datatools service (2026-11-24). Owner only (routes enforce data.export / data.import / data.bulk).
 *
 * Export: one read per entity, Owner scope (the Owner sees every record), capped at EXPORT_ROW_CAP rows, Excel (.xlsx)
 *   or CSV; filters use the list endpoint's names. Step-up TOTP (10 min) like report exports; audited data.exported.
 * Import: Excel/CSV rows → the entity's own create schema → the module's own create command, one transaction per row
 *   (a bad row never blocks the good ones). `dryRun` validates and resolves references without writing anything.
 * Bulk: each selected id goes through the module's own command (version read fresh), one transaction per record.
 */
import type { Request } from 'express';
import { z } from 'zod';
import { pool, type Queryable } from '../../db/pool.js';
import { principalFromRequest } from '../../shared/access.js';
import { HttpError, isHttpError } from '../../shared/errors.js';
import { holdsRoleSql } from '../../shared/roleSql.js';
import { parseSheet, SheetError, toCsv, toXlsx, type Cell, type Column } from '../../shared/sheets.js';
import { SqlParams } from '../../shared/sql.js';
import { audit, runCommand } from '../../shared/tx.js';
import { createBusiness, createCategory, deactivateCategory, setBusinessArchived } from '../businesses/service.js';
import { CreateBusinessSchema } from '../businesses/schemas.js';
import { findCategoryByNormalizedName } from '../businesses/repo.js';
import { normalizeName } from '../duplicates/service.js';
import { createEmployee, setEmployeeStatus } from '../employees/service.js';
import { CreateEmployeeSchema } from '../employees/schemas.js';
import { assertStepUp } from '../reports/service.js';
import { createTarget, createWorkItem, updateWorkItem } from '../work/service.js';
import { CreateTargetSchema, CreateWorkItemSchema } from '../work/schemas.js';
import type { BulkEntity, ExportEntity, ImportEntity } from './schemas.js';

export const EXPORT_ROW_CAP = 10_000;
export const IMPORT_ROW_CAP = 2_000;

type Row = Record<string, unknown>;
type Filters = Record<string, string | number | boolean | undefined>;

const str = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : String(v));
const like = (s: string) => `%${s.toLowerCase().replace(/[\\%_]/g, (c) => '\\' + c)}%`;
const iso = (v: unknown): Cell => (v instanceof Date ? v.toISOString() : (v as Cell));
const day = (v: unknown): Cell => (v instanceof Date ? v.toISOString().slice(0, 10) : (v as Cell));

interface ExportSpec {
  title: string;
  /** Builds the WHERE clauses (Owner scope) from the list page's filters. */
  where: (f: Filters, p: SqlParams) => string[];
  from: string;
  select: string;
  order: string;
  columns: Column<Row>[];
}

const c = (header: string, key: string, fmt: (v: unknown) => Cell = (v) => v as Cell): Column<Row> => ({ header, value: (r) => fmt(r[key]) });

const SPECS: Record<ExportEntity, ExportSpec> = {
  employees: {
    title: 'Employees',
    from: 'employees e',
    select: `e.full_name, e.email, e.role,
      ARRAY_TO_STRING(ARRAY(SELECT er.role_id FROM employee_roles er WHERE er.employee_id = e.id AND er.role_id <> e.role ORDER BY 1), ', ') AS extra_roles,
      e.phone, e.department, e.job_title, e.is_active, e.created_at`,
    where: (f, p) => {
      const w = ['e.deleted_at IS NULL'];
      if (str(f.q)) w.push(`(LOWER(e.full_name) LIKE ${p.add(like(String(f.q)))} OR LOWER(e.email) LIKE ${p.add(like(String(f.q)))})`);
      if (str(f.role)) w.push(holdsRoleSql('e', `${p.add(String(f.role))}::text`));
      if (f.status === 'active') w.push('e.is_active');
      if (f.status === 'deactivated') w.push('NOT e.is_active');
      return w;
    },
    order: 'e.full_name, e.id',
    columns: [
      c('Full name', 'full_name'), c('Email', 'email'), c('Main role', 'role'), c('Additional roles', 'extra_roles'),
      c('Phone', 'phone'), c('Department', 'department'), c('Job title', 'job_title'),
      c('Active', 'is_active', (v) => (v ? 'Yes' : 'No')), c('Created', 'created_at', iso),
    ],
  },
  businesses: {
    title: 'Businesses',
    from: 'businesses b LEFT JOIN categories cat ON cat.id = b.category_id LEFT JOIN categories pcat ON pcat.id = cat.parent_id LEFT JOIN employees cr ON cr.id = b.created_by',
    select: `b.name, b.branch, cat.name AS category, pcat.name AS parent_category,
      ARRAY_TO_STRING(ARRAY(SELECT COALESCE(ph.country_code, '') || ' ' || ph.number FROM business_phones ph WHERE ph.business_id = b.id ORDER BY ph.position), '; ') AS phones,
      ARRAY_TO_STRING(ARRAY(SELECT s.platform || ':' || s.handle FROM social_accounts s WHERE s.business_id = b.id ORDER BY s.position), '; ') AS social,
      b.website, b.notes, cr.full_name AS created_by, b.created_at, b.archived_at`,
    where: (f, p) => {
      const w: string[] = [];
      const a = str(f.archived) ?? 'exclude';
      if (a === 'exclude') w.push('b.archived_at IS NULL');
      if (a === 'only') w.push('b.archived_at IS NOT NULL');
      if (str(f.q)) w.push(`LOWER(b.name) LIKE ${p.add(like(String(f.q)))}`);
      // The list page filters by name (or id); a main category includes its sub-categories.
      if (str(f.category)) {
        const v = p.add(String(f.category).toLowerCase());
        w.push(`${v} IN (cat.id::text, pcat.id::text, LOWER(cat.name), LOWER(pcat.name))`);
      }
      if (str(f.createdBy)) w.push(`${p.add(String(f.createdBy).toLowerCase())} IN (cr.id::text, LOWER(cr.full_name))`);
      if (f.website === 'yes') w.push(`COALESCE(b.website, '') <> ''`);
      if (f.website === 'no') w.push(`COALESCE(b.website, '') = ''`);
      return w;
    },
    order: 'b.name, b.id',
    columns: [
      c('Name', 'name'), c('Branch', 'branch'), c('Category', 'category'), c('Main category', 'parent_category'), c('Phones', 'phones'), c('Social', 'social'),
      c('Website', 'website'), c('Notes', 'notes'), c('Created by', 'created_by'), c('Created', 'created_at', iso),
      c('Archived', 'archived_at', iso),
    ],
  },
  categories: {
    title: 'Categories',
    from: 'categories cat LEFT JOIN categories pcat ON pcat.id = cat.parent_id',
    select: `cat.name, pcat.name AS parent_category, cat.is_active, (SELECT count(*)::int FROM businesses b WHERE b.category_id = cat.id AND b.archived_at IS NULL) AS businesses, cat.created_at`,
    where: (f) => (f.status === 'active' ? ['cat.is_active'] : f.status === 'inactive' ? ['NOT cat.is_active'] : []),
    // Main categories first, so the file can be imported again as it is.
    order: 'cat.parent_id IS NOT NULL, pcat.name, cat.name',
    columns: [c('Name', 'name'), c('Main category', 'parent_category'), c('Active', 'is_active', (v) => (v ? 'Yes' : 'No')), c('Businesses', 'businesses'), c('Created', 'created_at', iso)],
  },
  targets: {
    title: 'Targets',
    from: 'targets t JOIN employees e ON e.id = t.employee_id',
    select: `e.full_name AS employee, e.email, t.metric, t.period, t.target_value::float AS target_value, t.start_date, t.end_date, t.territory, t.archived_at`,
    where: (f, p) => {
      const w = [str(f.archived) === 'include' ? 'TRUE' : str(f.archived) === 'only' ? 't.archived_at IS NOT NULL' : 't.archived_at IS NULL'];
      if (str(f.employeeId)) w.push(`t.employee_id::text = ${p.add(String(f.employeeId))}`);
      return w;
    },
    order: 'e.full_name, t.start_date DESC',
    columns: [
      c('Employee', 'employee'), c('Employee email', 'email'), c('Metric', 'metric'), c('Period', 'period'), c('Target', 'target_value'),
      c('Start date', 'start_date', day), c('End date', 'end_date', day), c('Territory', 'territory'), c('Archived', 'archived_at', iso),
    ],
  },
  work_items: {
    title: 'Work items',
    from: 'work_items w JOIN employees e ON e.id = w.assignee_id',
    select: `w.title, e.full_name AS assignee, e.email, w.status, w.due_date, w.description, w.created_at`,
    where: (f, p) => {
      const w: string[] = [];
      if (str(f.status)) w.push(`w.status = ${p.add(String(f.status))}`);
      if (f.state === 'open') w.push(`w.status IN ('open', 'in_progress')`);
      if (str(f.assigneeId)) w.push(`w.assignee_id::text = ${p.add(String(f.assigneeId))}`);
      return w;
    },
    order: 'w.due_date NULLS LAST, w.created_at',
    columns: [
      c('Title', 'title'), c('Assignee', 'assignee'), c('Assignee email', 'email'), c('Status', 'status'),
      c('Due', 'due_date', iso), c('Description', 'description'), c('Created', 'created_at', iso),
    ],
  },
  attendance_sessions: {
    title: 'Attendance',
    from: 'attendance_sessions s JOIN employees e ON e.id = s.employee_id',
    select: `e.full_name AS employee, s.work_date, COALESCE(s.effective_check_in_at, s.check_in_at) AS check_in,
      COALESCE(s.effective_check_out_at, s.check_out_at) AS check_out, s.state, s.remote, s.adjusted, s.summary_work_completed`,
    where: (f, p) => {
      const w: string[] = [];
      if (str(f.from)) w.push(`s.work_date >= ${p.add(String(f.from))}::date`);
      if (str(f.to)) w.push(`s.work_date <= ${p.add(String(f.to))}::date`);
      if (str(f.employeeId)) w.push(`s.employee_id::text = ${p.add(String(f.employeeId))}`);
      if (str(f.state)) w.push(`s.state = ${p.add(String(f.state))}`);
      return w;
    },
    order: 's.work_date DESC, e.full_name',
    columns: [
      c('Employee', 'employee'), c('Work date', 'work_date', day), c('Check-in', 'check_in', iso), c('Check-out', 'check_out', iso),
      c('State', 'state'), c('Remote', 'remote', (v) => (v ? 'Yes' : 'No')), c('Adjusted', 'adjusted', (v) => (v ? 'Yes' : 'No')),
      c('Work completed', 'summary_work_completed'),
    ],
  },
  follow_ups: {
    title: 'Follow-ups',
    from: 'follow_ups fu JOIN businesses b ON b.id = fu.business_id JOIN employees e ON e.id = fu.responsible_id',
    select: `b.name AS business, e.full_name AS responsible, fu.scheduled_for, fu.state, fu.purpose, fu.completed_at, fu.cancel_reason`,
    where: (f, p) => {
      const w: string[] = [];
      if (str(f.state) && f.state !== 'all') w.push(`fu.state = ${p.add(String(f.state))}`);
      if (str(f.from)) w.push(`fu.scheduled_for >= ${p.add(String(f.from))}::timestamptz`);
      if (str(f.to)) w.push(`fu.scheduled_for <= ${p.add(String(f.to))}::timestamptz`);
      if (str(f.responsibleId)) w.push(`fu.responsible_id::text = ${p.add(String(f.responsibleId))}`);
      return w;
    },
    order: 'fu.scheduled_for DESC',
    columns: [
      c('Business', 'business'), c('Responsible', 'responsible'), c('Scheduled for', 'scheduled_for', iso), c('State', 'state'),
      c('Purpose', 'purpose'), c('Completed', 'completed_at', iso), c('Cancel reason', 'cancel_reason'),
    ],
  },
  deals: {
    title: 'Deals',
    from: 'deals d JOIN businesses b ON b.id = d.business_id LEFT JOIN employees dv ON dv.id = d.assigned_developer_id',
    select: `d.code, b.name AS business, d.stage, dv.full_name AS developer, d.contract_amount::float AS contract_amount, d.contract_currency,
      d.payment_amount::float AS payment_amount, d.payment_currency, d.signature_date, d.payment_date, d.created_at, d.closed_at, d.not_proceeding_reason`,
    where: (f, p) => {
      const w: string[] = [];
      if (str(f.stage)) w.push(`d.stage = ${p.add(String(f.stage))}`);
      if (f.tab === 'closed') w.push(`d.stage = 'closed'`);
      if (f.tab === 'accepted') w.push(`d.stage <> 'closed'`);
      if (str(f.q)) w.push(`(LOWER(b.name) LIKE ${p.add(like(String(f.q)))} OR LOWER(d.code) LIKE ${p.add(like(String(f.q)))})`);
      if (str(f.from)) w.push(`d.created_at >= ${p.add(String(f.from))}::timestamptz`);
      if (str(f.to)) w.push(`d.created_at <= ${p.add(String(f.to))}::timestamptz`);
      return w;
    },
    order: 'd.created_at DESC',
    columns: [
      c('Code', 'code'), c('Business', 'business'), c('Stage', 'stage'), c('Developer', 'developer'), c('Contract amount', 'contract_amount'),
      c('Contract currency', 'contract_currency'), c('Payment amount', 'payment_amount'), c('Payment currency', 'payment_currency'),
      c('Signed', 'signature_date', day), c('Paid', 'payment_date', day), c('Created', 'created_at', iso), c('Closed', 'closed_at', iso),
      c('Not proceeding reason', 'not_proceeding_reason'),
    ],
  },
  projects: {
    title: 'Projects',
    from: 'projects pr JOIN businesses b ON b.id = pr.business_id',
    select: `pr.code, pr.name, b.name AS business, pr.status, pr.start_date, pr.target_date, pr.delivered_at, pr.completed_at, pr.cancelled_at,
      ARRAY_TO_STRING(ARRAY(SELECT e.full_name FROM project_developer_assignments a JOIN employees e ON e.id = a.developer_id WHERE a.project_id = pr.id AND a.unassigned_at IS NULL ORDER BY 1), ', ') AS developers`,
    where: (f, p) => {
      const w: string[] = [];
      if (str(f.status)) w.push(`pr.status = ${p.add(String(f.status))}`);
      if (f.overdueOnly === true || f.overdueOnly === 'true') w.push(`pr.target_date < CURRENT_DATE AND pr.status NOT IN ('completed', 'cancelled', 'delivered')`);
      return w;
    },
    order: 'pr.target_date NULLS LAST, pr.code',
    columns: [
      c('Code', 'code'), c('Name', 'name'), c('Business', 'business'), c('Status', 'status'), c('Developers', 'developers'),
      c('Start', 'start_date', day), c('Target', 'target_date', day), c('Delivered', 'delivered_at', iso), c('Completed', 'completed_at', iso),
      c('Cancelled', 'cancelled_at', iso),
    ],
  },
  corrections: {
    title: 'Correction requests',
    from: 'data_correction_requests r JOIN businesses b ON b.id = r.business_id JOIN employees e ON e.id = r.requested_by',
    select: `b.name AS business, r.issue_type, r.field, r.description, r.suggested_value, r.status, e.full_name AS requested_by, r.created_at, r.resolved_at, r.resolution_note`,
    where: (f, p) => {
      const w: string[] = [];
      if (str(f.status)) w.push(`r.status = ${p.add(String(f.status))}`);
      if (f.tab === 'open') w.push(`r.status IN ('submitted', 'in_review')`);
      if (str(f.q)) w.push(`LOWER(b.name) LIKE ${p.add(like(String(f.q)))}`);
      return w;
    },
    order: 'r.created_at DESC',
    columns: [
      c('Business', 'business'), c('Issue', 'issue_type'), c('Field', 'field'), c('Description', 'description'), c('Suggested value', 'suggested_value'),
      c('Status', 'status'), c('Requested by', 'requested_by'), c('Created', 'created_at', iso), c('Resolved', 'resolved_at', iso), c('Note', 'resolution_note'),
    ],
  },
  calling_assignments: {
    title: 'Calling assignments',
    from: 'calling_assignments ca JOIN businesses b ON b.id = ca.business_id JOIN employees e ON e.id = ca.assignee_id',
    select: `b.name AS business, e.full_name AS assignee, ca.source, ca.started_at, ca.ended_at, ca.end_reason`,
    where: (f, p) => {
      const w = [f.history === true || f.history === 'true' ? 'TRUE' : 'ca.ended_at IS NULL'];
      if (str(f.assigneeId)) w.push(`ca.assignee_id::text = ${p.add(String(f.assigneeId))}`);
      if (str(f.q)) w.push(`LOWER(b.name) LIKE ${p.add(like(String(f.q)))}`);
      return w;
    },
    order: 'ca.started_at DESC',
    columns: [
      c('Business', 'business'), c('Assignee', 'assignee'), c('Source', 'source'), c('Started', 'started_at', iso), c('Ended', 'ended_at', iso),
      c('End reason', 'end_reason'),
    ],
  },
};

export async function exportList(
  req: Request,
  entity: ExportEntity,
  body: { format: 'xlsx' | 'csv'; filters: Filters; totpCode?: string }
): Promise<{ file: Buffer; fileName: string; contentType: string; rows: number; truncated: boolean }> {
  const spec = SPECS[entity];
  await assertStepUp(req, `data:${entity}`, body.totpCode);
  const p = new SqlParams();
  const where = spec.where(body.filters ?? {}, p);
  const { rows } = await pool.query<Row>(
    `SELECT ${spec.select} FROM ${spec.from} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ${spec.order} LIMIT ${EXPORT_ROW_CAP + 1}`,
    p.values
  );
  const truncated = rows.length > EXPORT_ROW_CAP;
  const data = truncated ? rows.slice(0, EXPORT_ROW_CAP) : rows;
  const file = body.format === 'csv' ? toCsv(data, spec.columns) : toXlsx(data, spec.columns, spec.title);
  await runCommand(req, (ctx) =>
    audit(ctx, {
      eventName: 'data.exported', // placeholder name (G2)
      entityType: 'export',
      entityId: null,
      payload: { entity, format: body.format, rows: data.length, truncated, filters: Object.keys(body.filters ?? {}) },
      sourceWorkflow: 'DATA-TOOLS',
    })
  );
  const stamp = new Date().toISOString().slice(0, 10);
  return {
    file,
    fileName: `${spec.title.toLowerCase().replace(/\s+/g, '-')}-${stamp}.${body.format}`,
    contentType: body.format === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    rows: data.length,
    truncated,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------------------------------------------
interface ImportSpec {
  /** Column headers of the template, in order (first = required ones). */
  headers: string[];
  /** Header aliases (lower-case) → canonical header. */
  aliases?: Record<string, string>;
  /** Row → the module's create input (throws HttpError/ZodError with a readable message). */
  build: (row: Record<string, string>, refs: Refs) => Promise<unknown>;
  create: (req: Request, input: unknown) => Promise<void>;
}

interface Refs {
  db: Queryable;
  employeeByEmail: (email: string) => Promise<string>;
  /** Normalized names of the main categories on earlier rows of this file (a later row may use one as its parent). */
  earlierCategories: Set<string>;
}

const split = (s: string | undefined) => (s ?? '').split(/[;,\n]/).map((x) => x.trim()).filter(Boolean);
const bad = (field: string, msg: string) => new HttpError(400, 'VALIDATION_ERROR', `${field}: ${msg}`);

const IMPORTS: Record<ImportEntity, ImportSpec> = {
  employees: {
    headers: ['Full name', 'Email', 'Main role', 'Additional roles', 'Phone', 'Department', 'Job title'],
    aliases: { name: 'Full name', role: 'Main role' },
    build: async (r, refs) => {
      const roles = await refs.db.query<{ id: string; name: string }>('SELECT id, name FROM custom_roles WHERE deactivated_at IS NULL');
      const roleId = (v: string) => {
        const k = v.trim().toLowerCase();
        const hit = roles.rows.find((x) => x.id.toLowerCase() === k || x.name.toLowerCase() === k || x.id.replace(/_/g, ' ') === k);
        if (!hit) throw bad('Role', `unknown role "${v}"`);
        return hit.id;
      };
      if (!r['Main role']) throw bad('Main role', 'required');
      return CreateEmployeeSchema.parse({
        fullName: r['Full name'],
        email: r['Email'],
        role: roleId(r['Main role']),
        additionalRoles: split(r['Additional roles']).map(roleId),
        phone: r['Phone'] || undefined,
        department: r['Department'] || undefined,
        jobTitle: r['Job title'] || undefined,
      });
    },
    create: async (req, input) => {
      const out = await runCommand(req, (ctx) => createEmployee(ctx, input as z.infer<typeof CreateEmployeeSchema>));
      if (out.kind === 'email_taken') throw bad('Email', 'already used by another employee');
    },
  },
  businesses: {
    headers: ['Name', 'Branch', 'Category', 'Phones', 'Social', 'Website', 'Notes'],
    build: async (r) => {
      const phones = split(r['Phones']).map((ph) => {
        const m = /^(\+?\d{1,4})[\s-]+(.+)$/.exec(ph);
        return m ? { countryCode: m[1].startsWith('+') ? m[1] : `+${m[1]}`, number: m[2] } : { countryCode: '', number: ph };
      });
      const social = split(r['Social']).map((s) => {
        const i = s.indexOf(':');
        if (i < 1) throw bad('Social', `use platform:handle, e.g. instagram:udigity (got "${s}")`);
        return { platform: s.slice(0, i).trim().toLowerCase(), handle: s.slice(i + 1).trim(), followers: null, lastPost: null };
      });
      return CreateBusinessSchema.parse({
        name: r['Name'],
        branch: r['Branch'] || null,
        category: r['Category'] || undefined,
        phones,
        social,
        website: r['Website'] || null,
        notes: r['Notes'] || null,
        // A similar NAME only warns in the app; an import continues (exact phone/name duplicates are still refused).
        confirmSimilar: true,
      });
    },
    create: async (req, input) => {
      await runCommand(req, (ctx) => createBusiness(ctx, principalFromRequest(req), input as z.infer<typeof CreateBusinessSchema>));
    },
  },
  categories: {
    headers: ['Name', 'Main category'],
    aliases: { 'parent category': 'Main category', parent: 'Main category' },
    build: async (r, refs) => {
      const name = (r['Name'] ?? '').trim();
      if (!name || name.length > 80) throw bad('Name', 'required, at most 80 characters');
      const parent = (r['Main category'] ?? '').trim();
      if (!parent) {
        refs.earlierCategories.add(normalizeName(name));
      } else if (!refs.earlierCategories.has(normalizeName(parent)) && !(await findCategoryByNormalizedName(refs.db, normalizeName(parent)))) {
        throw bad('Main category', `"${parent}" does not exist; add it first or on an earlier row`);
      }
      return { name, parent };
    },
    create: async (req, input) => {
      const { name, parent } = input as { name: string; parent: string };
      await runCommand(req, async (ctx) => {
        const row = parent ? await findCategoryByNormalizedName(ctx.tx, normalizeName(parent)) : null;
        if (parent && !row) throw bad('Main category', `"${parent}" does not exist`);
        return createCategory(ctx, name, row?.id ?? null);
      });
    },
  },
  targets: {
    headers: ['Employee email', 'Metric', 'Period', 'Target', 'Start date', 'End date', 'Territory'],
    build: async (r, refs) =>
      CreateTargetSchema.parse({
        employeeId: await refs.employeeByEmail(r['Employee email']),
        metric: (r['Metric'] ?? '').trim().toLowerCase(),
        period: (r['Period'] ?? '').trim().toLowerCase(),
        targetValue: Number(r['Target']),
        startDate: excelDate(r['Start date']),
        endDate: r['End date'] ? excelDate(r['End date']) : undefined,
        territory: r['Territory'] || undefined,
      }),
    create: async (req, input) => {
      await createTarget(req, input as z.infer<typeof CreateTargetSchema>);
    },
  },
  work_items: {
    headers: ['Assignee email', 'Title', 'Description', 'Due date'],
    build: async (r, refs) =>
      CreateWorkItemSchema.parse({
        assigneeId: await refs.employeeByEmail(r['Assignee email']),
        title: r['Title'],
        description: r['Description'] || undefined,
        dueDate: r['Due date'] ? excelDate(r['Due date']) : undefined,
      }),
    create: async (req, input) => {
      await createWorkItem(req, input as z.infer<typeof CreateWorkItemSchema>);
    },
  },
};

/** Accepts 2026-11-24, 24/11/2026 or an Excel serial day number. */
function excelDate(v: string | undefined): string {
  const s = (v ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  if (/^\d{4,5}(\.\d+)?$/.test(s)) return new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 86_400_000).toISOString().slice(0, 10);
  throw bad('Date', `"${s}" is not a date (use YYYY-MM-DD)`);
}

function messageOf(err: unknown): string {
  if (err instanceof z.ZodError) {
    return err.issues.map((i) => `${i.path.join('.') || 'value'}: ${i.message}`).join('; ');
  }
  if (isHttpError(err)) {
    const details = (err as HttpError & { details?: Record<string, string[]> }).details;
    const extra = details ? Object.entries(details).map(([k, v]) => `${k}: ${[].concat(v as never).join(', ')}`).join('; ') : '';
    return extra ? `${err.message} (${extra})` : err.message;
  }
  return 'Unexpected error';
}

export function importTemplate(entity: ImportEntity, format: 'xlsx' | 'csv'): { file: Buffer; fileName: string; contentType: string } {
  const cols = IMPORTS[entity].headers.map((h) => ({ header: h, value: () => '' as Cell }));
  return {
    file: format === 'csv' ? toCsv([], cols) : toXlsx([], cols, 'Import'),
    fileName: `import-${entity.replace(/_/g, '-')}-template.${format}`,
    contentType: format === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
}

export interface ImportReport {
  dryRun: boolean;
  total: number;
  ok: number;
  failed: number;
  rows: { row: number; ok: boolean; error?: string }[];
}

export async function importList(req: Request, entity: ImportEntity, file: Buffer, fileName: string, dryRun: boolean): Promise<ImportReport> {
  const spec = IMPORTS[entity];
  let sheet;
  try {
    sheet = parseSheet(file, fileName, IMPORT_ROW_CAP);
  } catch (err) {
    if (err instanceof SheetError) throw new HttpError(400, 'VALIDATION_ERROR', err.message);
    throw err;
  }
  const canon = (h: string) => {
    const k = h.trim().toLowerCase();
    return spec.headers.find((x) => x.toLowerCase() === k) ?? spec.aliases?.[k] ?? h.trim();
  };
  const emailCache = new Map<string, string>();
  const refs: Refs = {
    db: pool,
    earlierCategories: new Set(),
    employeeByEmail: async (email) => {
      const e = (email ?? '').trim().toLowerCase();
      if (!e) throw bad('Email', 'required');
      if (!emailCache.has(e)) {
        const { rows } = await pool.query<{ id: string }>('SELECT id FROM employees WHERE LOWER(email) = $1 AND is_active AND deleted_at IS NULL', [e]);
        if (!rows[0]) throw bad('Email', `no active employee with ${e}`);
        emailCache.set(e, rows[0].id);
      }
      return emailCache.get(e)!;
    },
  };
  const report: ImportReport = { dryRun, total: sheet.rows.length, ok: 0, failed: 0, rows: [] };
  for (let i = 0; i < sheet.rows.length; i++) {
    const raw = Object.fromEntries(Object.entries(sheet.rows[i]).map(([k, v]) => [canon(k), v]));
    try {
      const input = await spec.build(raw, refs);
      if (!dryRun) await spec.create(req, input);
      report.ok++;
      report.rows.push({ row: i + 2, ok: true });
    } catch (err) {
      report.failed++;
      report.rows.push({ row: i + 2, ok: false, error: messageOf(err) });
    }
  }
  if (!dryRun) {
    await runCommand(req, (ctx) =>
      audit(ctx, {
        eventName: 'data.imported', // placeholder name (G2)
        entityType: 'import',
        entityId: null,
        payload: { entity, total: report.total, ok: report.ok, failed: report.failed },
        sourceWorkflow: 'DATA-TOOLS',
      })
    );
  }
  return report;
}

// ---------------------------------------------------------------------------------------------------------------
// Bulk actions
// ---------------------------------------------------------------------------------------------------------------
export const BULK_ACTIONS: Record<BulkEntity, string[]> = {
  employees: ['deactivate', 'activate'],
  businesses: ['archive', 'restore'],
  categories: ['deactivate', 'activate'],
  targets: ['archive', 'restore'],
  work_items: ['complete', 'cancel', 'reopen'],
};

export interface BulkReport {
  total: number;
  ok: number;
  failed: number;
  results: { id: string; ok: boolean; error?: string }[];
}

async function versionOf(table: string, id: string): Promise<number> {
  const { rows } = await pool.query<{ version: number }>(`SELECT version FROM ${table} WHERE id = $1`, [id]);
  if (!rows[0]) throw new HttpError(404, 'NOT_FOUND', 'Not found');
  return rows[0].version;
}

export async function bulkAction(req: Request, entity: BulkEntity, ids: string[], action: string, reason?: string): Promise<BulkReport> {
  if (!BULK_ACTIONS[entity].includes(action)) throw new HttpError(400, 'VALIDATION_ERROR', `Unknown action "${action}" for ${entity}`);
  const report: BulkReport = { total: ids.length, ok: 0, failed: 0, results: [] };
  for (const id of entity === 'categories' ? await categoryOrder(ids, action) : new Set(ids)) {
    try {
      await runOne(req, entity, id, action, reason);
      report.ok++;
      report.results.push({ id, ok: true });
    } catch (err) {
      report.failed++;
      report.results.push({ id, ok: false, error: messageOf(err) });
    }
  }
  return report;
}

/** Sub-categories first when deactivating, main ones first when reactivating, so a whole family can go in one selection. */
async function categoryOrder(ids: string[], action: string): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>('SELECT id FROM categories WHERE id = ANY($1::uuid[]) AND parent_id IS NOT NULL', [ids]);
  const subs = new Set(rows.map((r) => r.id));
  const main = [...new Set(ids)].filter((id) => !subs.has(id));
  return action === 'deactivate' ? [...subs, ...main] : [...main, ...subs];
}

async function runOne(req: Request, entity: BulkEntity, id: string, action: string, reason?: string): Promise<void> {
  switch (entity) {
    case 'employees': {
      const version = await versionOf('employees', id);
      const out = await runCommand(req, (ctx) => setEmployeeStatus(ctx, id, { isActive: action === 'activate', version, reason }));
      if (out.kind === 'self') throw new HttpError(409, 'STATE_CONFLICT', 'You cannot deactivate your own account');
      if (out.kind === 'last_owner') throw new HttpError(409, 'STATE_CONFLICT', 'The last active Owner cannot be deactivated');
      if (out.kind === 'not_found') throw new HttpError(404, 'NOT_FOUND', 'Employee not found');
      if (out.kind === 'conflict') throw new HttpError(409, 'VERSION_CONFLICT', 'Changed by someone else; try again');
      return;
    }
    case 'businesses': {
      const version = await versionOf('businesses', id);
      await runCommand(req, (ctx) => setBusinessArchived(ctx, principalFromRequest(req), id, version, action === 'archive', reason ?? null));
      return;
    }
    case 'categories': {
      const version = await versionOf('categories', id);
      if (action === 'deactivate') await runCommand(req, (ctx) => deactivateCategory(ctx, id, version));
      else await runCommand(req, (ctx) => reactivateCategory(ctx, id, version));
      return;
    }
    case 'targets': {
      await runCommand(req, (ctx) => setTargetArchived(ctx, id, action === 'archive', reason));
      return;
    }
    case 'work_items': {
      const version = await versionOf('work_items', id);
      const status = action === 'complete' ? 'completed' : action === 'cancel' ? 'cancelled' : 'open';
      await updateWorkItem(req, id, { version, status } as Parameters<typeof updateWorkItem>[2]);
      return;
    }
  }
}

/** Categories had no way back (2026-11-24): reactivating keeps the name unique among active categories. */
export async function reactivateCategory(ctx: Parameters<Parameters<typeof runCommand>[1]>[0], id: string, version: number): Promise<void> {
  const { rows } = await ctx.tx.query<{ is_active: boolean; version: number; normalized_name: string; parent_id: string | null }>(
    'SELECT is_active, version, normalized_name, parent_id FROM categories WHERE id = $1 FOR UPDATE',
    [id]
  );
  const cat = rows[0];
  if (!cat) throw new HttpError(404, 'NOT_FOUND', 'Category not found');
  if (cat.version !== version) throw new HttpError(409, 'VERSION_CONFLICT', 'Changed by someone else; try again');
  if (cat.is_active) return;
  if (cat.parent_id) {
    const parent = await ctx.tx.query<{ is_active: boolean }>('SELECT is_active FROM categories WHERE id = $1 FOR UPDATE', [cat.parent_id]);
    if (!parent.rows[0]?.is_active) throw new HttpError(422, 'RULE_VIOLATION', 'Its main category is inactive. Reactivate that one first');
  }
  const clash = await ctx.tx.query('SELECT 1 FROM categories WHERE normalized_name = $1 AND is_active AND id <> $2', [cat.normalized_name, id]);
  if (clash.rowCount) throw new HttpError(409, 'CONFLICT_DUPLICATE', 'An active category already has this name');
  await ctx.tx.query('UPDATE categories SET is_active = true, version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = $1', [id]);
  await audit(ctx, { eventName: 'category.reactivated', entityType: 'category', entityId: id, sourceWorkflow: 'DATA-TOOLS' });
}

/** Targets had no archive (2026-11-24, migration 999_staff_zzz_data_tools). Archived targets stop counting on My Day. */
export async function setTargetArchived(
  ctx: Parameters<Parameters<typeof runCommand>[1]>[0],
  id: string,
  archive: boolean,
  reason?: string
): Promise<void> {
  const { rowCount } = await ctx.tx.query(
    `UPDATE targets SET archived_at = ${archive ? 'CURRENT_TIMESTAMP' : 'NULL'}, version = version + 1, updated_at = CURRENT_TIMESTAMP
      WHERE id = $1 AND (archived_at IS NULL) = $2`,
    [id, archive]
  );
  if (!rowCount) {
    const exists = await ctx.tx.query('SELECT 1 FROM targets WHERE id = $1', [id]);
    if (!exists.rowCount) throw new HttpError(404, 'NOT_FOUND', 'Target not found');
    return; // already in that state
  }
  await audit(ctx, { eventName: archive ? 'target.archived' : 'target.restored', entityType: 'target', entityId: id, reason: reason ?? null, sourceWorkflow: 'DATA-TOOLS' });
}
