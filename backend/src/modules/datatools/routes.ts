/** MOD-datatools routes, mounted at /api/data (2026-11-24). Owner only; see service.ts. */
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticate } from '../../middleware/auth.js';
import { requireAction } from '../../shared/access.js';
import { HttpError } from '../../shared/errors.js';
import { BULK_ENTITIES, BulkBodySchema, EXPORT_ENTITIES, ExportBodySchema, IMPORT_ENTITIES } from './schemas.js';
import { BULK_ACTIONS, bulkAction, exportList, EXPORT_ROW_CAP, importList, importTemplate, IMPORT_ROW_CAP } from './service.js';
import { createRule, listRules, RecurringPatchSchema, RecurringRuleSchema, runDueRules, updateRule } from './recurring.js';
import { pool } from '../../db/pool.js';
import { runCommand } from '../../shared/tx.js';

const router = Router();
const ExportEntity = z.enum(EXPORT_ENTITIES);
const ImportEntity = z.enum(IMPORT_ENTITIES);
const BulkEntity = z.enum(BULK_ENTITIES);

const h =
  (fn: (req: Request, res: Response) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next);

function sendFile(res: Response, f: { file: Buffer; fileName: string; contentType: string }, extra: Record<string, string> = {}) {
  res.setHeader('Content-Type', f.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${f.fileName}"`);
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
  res.status(200).send(f.file);
}

// GET /api/data/catalog — what this list page can export / import / bulk-edit (drives the toolbar buttons).
router.get('/catalog', authenticate, requireAction('data.export'), (_req, res) => {
  res.json({ export: EXPORT_ENTITIES, import: IMPORT_ENTITIES, bulk: BULK_ACTIONS, exportRowCap: EXPORT_ROW_CAP, importRowCap: IMPORT_ROW_CAP });
});

// POST /api/data/export/:entity  { format, filters, totpCode? }  → file download
router.post(
  '/export/:entity',
  authenticate,
  requireAction('data.export'),
  h(async (req, res) => {
    const entity = ExportEntity.parse(req.params.entity);
    const body = ExportBodySchema.parse(req.body ?? {});
    const out = await exportList(req, entity, body as Parameters<typeof exportList>[2]);
    sendFile(res, out, { 'X-Export-Row-Count': String(out.rows), 'X-Export-Truncated': String(out.truncated), 'X-Export-Row-Cap': String(EXPORT_ROW_CAP) });
  })
);

// GET /api/data/template/:entity?format=xlsx|csv — empty import sheet with the right column names.
router.get(
  '/template/:entity',
  authenticate,
  requireAction('data.import'),
  h(async (req, res) => {
    const entity = ImportEntity.parse(req.params.entity);
    const format = req.query.format === 'csv' ? 'csv' : 'xlsx';
    sendFile(res, importTemplate(entity, format));
  })
);

// POST /api/data/import/:entity?dryRun=true  (raw file body, X-File-Name header) → per-row report
router.post(
  '/import/:entity',
  authenticate,
  requireAction('data.import'),
  express.raw({ type: ['application/octet-stream', 'text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], limit: '5mb' }),
  h(async (req, res) => {
    const entity = ImportEntity.parse(req.params.entity);
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'VALIDATION_ERROR', 'Attach a .xlsx or .csv file');
    const fileName = String(req.get('x-file-name') ?? '').slice(0, 200);
    const dryRun = req.query.dryRun !== 'false';
    res.json(await importList(req, entity, req.body, fileName, dryRun));
  })
);

// POST /api/data/bulk/:entity  { ids, action, reason? } → per-record report
router.post(
  '/bulk/:entity',
  authenticate,
  requireAction('data.bulk'),
  h(async (req, res) => {
    const entity = BulkEntity.parse(req.params.entity);
    const body = BulkBodySchema.parse(req.body);
    res.json(await bulkAction(req, entity, body.ids, body.action, body.reason));
  })
);

// ---- Automatic records (recurring rules) ----
router.get(
  '/recurring',
  authenticate,
  requireAction('data.automate'),
  h(async (req, res) => {
    res.json(await listRules(pool, req.query.archived === 'include'));
  })
);
router.post(
  '/recurring',
  authenticate,
  requireAction('data.automate'),
  h(async (req, res) => {
    const body = RecurringRuleSchema.parse(req.body);
    res.status(201).json(await runCommand(req, (ctx) => createRule(ctx, body)));
  })
);
router.patch(
  '/recurring/:id',
  authenticate,
  requireAction('data.automate'),
  h(async (req, res) => {
    const id = z.string().uuid().parse(req.params.id);
    const body = RecurringPatchSchema.parse(req.body);
    res.json(await runCommand(req, (ctx) => updateRule(ctx, id, body)));
  })
);
// Run the due rules now (same job body; idempotent per rule and date).
router.post(
  '/recurring/run',
  authenticate,
  requireAction('data.automate'),
  h(async (req, res) => {
    res.json(await runCommand(req, (ctx) => runDueRules(ctx)));
  })
);

export default router;
