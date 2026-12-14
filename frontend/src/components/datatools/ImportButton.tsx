'use client';

import React, { useRef, useState } from 'react';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Icon } from '@/components/ui/Icon';
import { useToast } from '@/components/ui/Toast';
import { ACTIONS } from '@/lib/actions';
import { ApiError } from '@/lib/api/client';
import { downloadTemplate, importFile, saveFile, type ImportEntity, type ImportReport, type SheetFormat } from '@/lib/api/datatools';
import { useCapability } from '@/lib/hooks/useCapability';

const HINTS: Record<ImportEntity, string> = {
  employees: 'Columns: Full name, Email, Main role, Additional roles (comma separated), Phone, Department, Job title. Each new employee gets an invitation email.',
  businesses: 'Columns: Name, Branch, Category, Phones (e.g. +961 70123456; separate several with ;), Social (platform:handle, e.g. instagram:udigity), Website, Notes. Duplicates are refused like in the form.',
  categories: 'Columns: Name, Main category (leave empty for a main category; fill it in to make a sub-category). Put main categories on earlier rows than their sub-categories.',
  targets: 'Columns: Employee email, Metric, Period (daily/weekly/monthly/quarterly), Target, Start date (YYYY-MM-DD), End date, Territory.',
  work_items: 'Columns: Assignee email, Title, Description, Due date (YYYY-MM-DD).',
};

/**
 * "Import" on an Owner list: download a template, pick an Excel/CSV file, preview (nothing is saved, every row is
 * checked with the same rules as the form), then import the valid rows. Hidden without `data.import`.
 */
export function ImportButton({ entity, noun, onDone, label = 'Import' }: { entity: ImportEntity; noun: string; onDone?: () => void; label?: string }) {
  const allowed = useCapability(ACTIONS.dataImport);
  const [open, setOpen] = useState(false);
  if (!allowed) return null;
  return (
    <>
      <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(true)} leadingIcon={<Icon name="plus" size={16} />}>
        {label}
      </Button>
      {open && <ImportDialog entity={entity} noun={noun} onClose={() => setOpen(false)} onDone={onDone} />}
    </>
  );
}

export function ImportDialog({ entity, noun, onClose, onDone }: { entity: ImportEntity; noun: string; onClose: () => void; onDone?: () => void }) {
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportReport | null>(null);
  const [result, setResult] = useState<ImportReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function template(format: SheetFormat) {
    try {
      saveFile(await downloadTemplate(entity, format), `${entity}-template.${format}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not download the template.');
    }
  }

  async function check(f: File) {
    setFile(f);
    setPreview(null);
    setResult(null);
    setError(null);
    setBusy(true);
    try {
      setPreview(await importFile(entity, f, true));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not read the file.');
    } finally {
      setBusy(false);
    }
  }

  async function commit() {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const r = await importFile(entity, file, false);
      setResult(r);
      onDone?.();
      toast.show({ tone: r.failed ? 'warning' : 'success', title: `Imported ${r.ok} of ${r.total} ${noun}` });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Import failed.');
    } finally {
      setBusy(false);
    }
  }

  const report = result ?? preview;
  const failedRows = report?.rows.filter((r) => !r.ok) ?? [];

  return (
    <Dialog
      isOpen
      onClose={busy ? () => undefined : onClose}
      title={`Import ${noun}`}
      description="Upload an Excel (.xlsx) or CSV file. You will see a preview before anything is saved."
      maxWidth="lg"
      footer={
        <div className="flex flex-wrap justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
            {result ? 'Done' : 'Cancel'}
          </Button>
          {!result && (
            <Button type="button" onClick={() => void commit()} isLoading={busy && Boolean(preview)} disabled={busy || !preview || preview.ok === 0}>
              {preview ? `Import ${preview.ok} valid ${preview.ok === 1 ? 'row' : 'rows'}` : 'Import'}
            </Button>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        <p className="text-[13px] text-text-secondary">{HINTS[entity]}</p>
        <div className="flex flex-wrap items-center gap-3 text-[13px]">
          <span className="text-text-secondary">Template:</span>
          <Button type="button" variant="link" onClick={() => void template('xlsx')}>
            Excel
          </Button>
          <Button type="button" variant="link" onClick={() => void template('csv')}>
            CSV
          </Button>
        </div>
        <div>
          <input
            ref={inputRef}
            type="file"
            accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="sr-only"
            aria-label="Choose a file to import"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void check(f);
              e.target.value = '';
            }}
          />
          <Button type="button" variant="secondary" onClick={() => inputRef.current?.click()} isLoading={busy && !preview} disabled={busy || Boolean(result)}>
            {file ? 'Choose another file' : 'Choose file…'}
          </Button>
          {file && <span className="ml-3 text-[13px] text-text-secondary">{file.name}</span>}
        </div>
        {error && <Alert tone="danger" title="Something went wrong" body={error} />}
        {report && (
          <Alert
            tone={report.failed ? 'warning' : 'success'}
            title={
              result
                ? `${report.ok} of ${report.total} rows imported`
                : `${report.ok} of ${report.total} rows are ready to import`
            }
            body={report.failed ? `${report.failed} ${report.failed === 1 ? 'row has' : 'rows have'} a problem and ${result ? 'were' : 'will be'} skipped.` : undefined}
          />
        )}
        {failedRows.length > 0 && (
          <div className="max-h-64 overflow-y-auto rounded-lg border border-border-default">
            <table className="w-full text-[13px]">
              <thead className="sticky top-0 bg-surface-subtle text-left">
                <tr>
                  <th className="px-3 py-2 font-medium text-text-secondary w-20">Row</th>
                  <th className="px-3 py-2 font-medium text-text-secondary">Problem</th>
                </tr>
              </thead>
              <tbody>
                {failedRows.map((r) => (
                  <tr key={r.row} className="border-t border-border-subtle">
                    <td className="px-3 py-2 tabular-nums">{r.row}</td>
                    <td className="px-3 py-2 text-text-primary">{r.error}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Dialog>
  );
}
