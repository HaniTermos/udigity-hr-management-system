/**
 * MOD-datatools (2026-11-24): Owner tools on every list — export to Excel/CSV, import from Excel/CSV, bulk actions.
 * Declared FROM the authz matrix (Owner only, 2FA complete, never grantable to a custom role).
 */
import { z } from 'zod';
import { defineMatrixActions } from '../access/schemas.js';
import { safeString } from '../../shared/validation.js';

export const DATATOOLS_ACTIONS = defineMatrixActions(['data.export', 'data.import', 'data.bulk', 'data.automate'] as const);

export const EXPORT_ENTITIES = [
  'employees',
  'businesses',
  'categories',
  'targets',
  'work_items',
  'attendance_sessions',
  'follow_ups',
  'deals',
  'projects',
  'corrections',
  'calling_assignments',
] as const;
export type ExportEntity = (typeof EXPORT_ENTITIES)[number];

export const IMPORT_ENTITIES = ['employees', 'businesses', 'categories', 'targets', 'work_items'] as const;
export type ImportEntity = (typeof IMPORT_ENTITIES)[number];

export const BULK_ENTITIES = ['employees', 'businesses', 'categories', 'targets', 'work_items'] as const;
export type BulkEntity = (typeof BULK_ENTITIES)[number];

const filterValue = z.union([safeString().max(200), z.boolean(), z.number()]).optional();

export const ExportBodySchema = z
  .object({
    format: z.enum(['xlsx', 'csv']).default('xlsx'),
    /** The list page's current filters (same names as the list endpoint); unknown keys are ignored. */
    filters: z.record(z.string().max(40), filterValue).default({}),
    /** Step-up: a current 6-digit code when the session has no confirmation from the last 10 minutes. */
    totpCode: z.string().trim().regex(/^\d{6}$/).optional(),
  })
  .strict();

export const BulkBodySchema = z
  .object({
    ids: z.array(z.string().uuid()).min(1).max(500),
    action: safeString().max(40),
    reason: safeString().trim().max(500).optional(),
  })
  .strict();
