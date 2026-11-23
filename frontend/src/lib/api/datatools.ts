/**
 * Owner data tools (backend modules/datatools, mounted at /api/data): list export (Excel/CSV), import with preview,
 * bulk actions. File transfers use raw `fetch` (binary bodies) with the same CSRF header as `apiFetch`.
 */
import { api, ApiError } from './client';
import { CSRF_HEADER, getCsrfToken } from './http';
import { parseRetryAfter } from './rateLimit';

export type ExportEntity =
  | 'employees'
  | 'businesses'
  | 'categories'
  | 'targets'
  | 'work_items'
  | 'attendance_sessions'
  | 'follow_ups'
  | 'deals'
  | 'projects'
  | 'corrections'
  | 'calling_assignments';
export type ImportEntity = 'employees' | 'businesses' | 'categories' | 'targets' | 'work_items';
export type BulkEntity = 'employees' | 'businesses' | 'categories' | 'targets' | 'work_items';
export type SheetFormat = 'xlsx' | 'csv';

export const dataPaths = {
  export: (e: ExportEntity) => `/api/data/export/${e}`,
  template: (e: ImportEntity, f: SheetFormat) => `/api/data/template/${e}?format=${f}`,
  import: (e: ImportEntity, dryRun: boolean) => `/api/data/import/${e}?dryRun=${dryRun}`,
  bulk: (e: BulkEntity) => `/api/data/bulk/${e}`,
} as const;

/** Any plain filter object of the list page (interfaces welcome); empty values are dropped before sending. */
export type ExportFilters = object;

export interface DownloadedFile {
  blob: Blob;
  filename: string | null;
  rowCount: number | null;
  truncated: boolean;
}

async function failure(res: Response): Promise<ApiError> {
  const body = (await res.json().catch(() => null)) as { error?: string; code?: string; details?: unknown } | null;
  const wait = parseRetryAfter(res.headers.get('Retry-After'));
  return new ApiError(res.status, body ? { ...body, ...(wait !== undefined ? { retryAfterSeconds: wait } : {}) } : null);
}

async function send(path: string, init: RequestInit): Promise<Response> {
  const headers = new Headers(init.headers);
  const method = (init.method ?? 'GET').toUpperCase();
  if (method !== 'GET') {
    const csrf = getCsrfToken();
    if (csrf) headers.set(CSRF_HEADER, csrf);
  }
  try {
    return await fetch(path, { ...init, headers, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, { error: 'Could not reach the server. Check your connection and try again.', code: 'NETWORK_ERROR' });
  }
}

async function asFile(res: Response): Promise<DownloadedFile> {
  if (!res.ok) throw await failure(res);
  const match = /filename="?([^";]+)"?/i.exec(res.headers.get('Content-Disposition') ?? '');
  const rows = Number(res.headers.get('X-Export-Row-Count'));
  return {
    blob: await res.blob(),
    filename: match ? match[1] : null,
    rowCount: res.headers.has('X-Export-Row-Count') && Number.isFinite(rows) ? rows : null,
    truncated: (res.headers.get('X-Export-Truncated') ?? '').toLowerCase() === 'true',
  };
}

/** Drops empty filter values so the server only sees the filters actually set on the page. */
function cleanFilters(filters: ExportFilters): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(filters as Record<string, unknown>)) {
    if (v === undefined || v === null || v === '') continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = v;
  }
  return out;
}

/** 403 `STEP_UP_REQUIRED` when the session has no 2FA confirmation from the last 10 minutes: retry with `totpCode`. */
export async function exportList(entity: ExportEntity, format: SheetFormat, filters: ExportFilters, totpCode?: string): Promise<DownloadedFile> {
  const res = await send(dataPaths.export(entity), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ format, filters: cleanFilters(filters), ...(totpCode ? { totpCode } : {}) }),
  });
  return asFile(res);
}

export async function downloadTemplate(entity: ImportEntity, format: SheetFormat): Promise<DownloadedFile> {
  return asFile(await send(dataPaths.template(entity, format), { method: 'GET' }));
}

export interface ImportReport {
  dryRun: boolean;
  total: number;
  ok: number;
  failed: number;
  rows: { row: number; ok: boolean; error?: string }[];
}

export async function importFile(entity: ImportEntity, file: File, dryRun: boolean): Promise<ImportReport> {
  const res = await send(dataPaths.import(entity, dryRun), {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name).slice(0, 200) },
    body: file,
  });
  if (!res.ok) throw await failure(res);
  return (await res.json()) as ImportReport;
}

export interface BulkReport {
  total: number;
  ok: number;
  failed: number;
  results: { id: string; ok: boolean; error?: string }[];
}

export async function runBulk(entity: BulkEntity, ids: string[], action: string, reason?: string): Promise<BulkReport> {
  return api.post<BulkReport>(dataPaths.bulk(entity), { ids, action, ...(reason ? { reason } : {}) });
}

/** Saves a downloaded file through a temporary link. */
export function saveFile(file: DownloadedFile, fallbackName: string): void {
  const url = window.URL.createObjectURL(file.blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.filename ?? fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.URL.revokeObjectURL(url);
}
