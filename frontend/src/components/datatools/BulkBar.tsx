'use client';

import React, { useCallback, useMemo, useState } from 'react';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Textarea } from '@/components/ui/Input';
import { useToast } from '@/components/ui/Toast';
import { ACTIONS } from '@/lib/actions';
import { ApiError } from '@/lib/api/client';
import { runBulk, type BulkEntity, type BulkReport } from '@/lib/api/datatools';
import { useCapability } from '@/lib/hooks/useCapability';

/** Row checkboxes for a list: ids selected on the current page. */
export function useRowSelection(ids: readonly string[]) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Keep only ids still on the page (filters, paging and refreshes change the rows).
  const visible = useMemo(() => new Set(ids), [ids]);
  const current = useMemo(() => new Set([...selected].filter((id) => visible.has(id))), [selected, visible]);
  const toggle = useCallback((id: string, on?: boolean) => {
    setSelected((s) => {
      const n = new Set(s);
      if (on ?? !n.has(id)) n.add(id);
      else n.delete(id);
      return n;
    });
  }, []);
  const allSelected = ids.length > 0 && ids.every((id) => current.has(id));
  const someSelected = current.size > 0 && !allSelected;
  const toggleAll = useCallback(() => {
    setSelected((s) => (ids.length > 0 && ids.every((id) => s.has(id)) ? new Set() : new Set(ids)));
  }, [ids]);
  const clear = useCallback(() => setSelected(new Set()), []);
  return { selected: current, isSelected: (id: string) => current.has(id), toggle, toggleAll, allSelected, someSelected, clear };
}

export type RowSelection = ReturnType<typeof useRowSelection>;

export interface BulkActionDef {
  action: string;
  label: string;
  /** Confirmation text; shown before running. */
  confirm: string;
  destructive?: boolean;
  /** Ask for an optional reason (stored in the audit log). */
  reason?: boolean;
}

/**
 * Bar shown when rows are selected on an Owner list: runs one action on every selected record through the server's
 * own rules (each record separately, audited), then shows how many succeeded and why the others failed.
 * Hidden without `data.bulk`.
 */
export function BulkBar({
  entity,
  selected,
  actions,
  noun,
  onClear,
  onDone,
}: {
  entity: BulkEntity;
  selected: ReadonlySet<string>;
  actions: BulkActionDef[];
  noun: [string, string];
  onClear: () => void;
  onDone?: () => void;
}) {
  const allowed = useCapability(ACTIONS.dataBulk);
  if (!allowed || selected.size === 0) return null;
  return <BulkBarInner entity={entity} selected={selected} actions={actions} noun={noun} onClear={onClear} onDone={onDone} />;
}

function BulkBarInner({
  entity,
  selected,
  actions,
  noun,
  onClear,
  onDone,
}: {
  entity: BulkEntity;
  selected: ReadonlySet<string>;
  actions: BulkActionDef[];
  noun: [string, string];
  onClear: () => void;
  onDone?: () => void;
}) {
  const toast = useToast();
  const [pending, setPending] = useState<BulkActionDef | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<BulkReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const n = selected.size;
  const label = `${n} ${n === 1 ? noun[0] : noun[1]}`;

  async function run() {
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      const r = await runBulk(entity, [...selected], pending.action, reason.trim() || undefined);
      setReport(r);
      onDone?.();
      if (r.failed === 0) {
        toast.show({ tone: 'success', title: `${pending.label}: ${r.ok} ${r.ok === 1 ? noun[0] : noun[1]} done` });
        close();
        onClear();
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  function close() {
    setPending(null);
    setReason('');
    setReport(null);
    setError(null);
  }

  return (
    <div
      role="region"
      aria-label="Bulk actions"
      className="flex flex-wrap items-center gap-2 rounded-lg border border-border-default bg-surface-selected px-3 py-2 text-[13px]"
    >
      <span className="font-semibold text-text-primary">{label} selected</span>
      {actions.map((a) => (
        <Button key={a.action} type="button" size="sm" variant={a.destructive ? 'destructive' : 'secondary'} onClick={() => setPending(a)}>
          {a.label}
        </Button>
      ))}
      <Button type="button" size="sm" variant="link" onClick={onClear}>
        Clear selection
      </Button>
      <Dialog
        isOpen={pending !== null}
        onClose={busy ? () => undefined : close}
        title={pending ? `${pending.label} ${label}?` : ''}
        description={report ? undefined : pending?.confirm}
        maxWidth="md"
        footer={
          <div className="flex justify-end gap-3">
            <Button type="button" variant="secondary" onClick={() => (report ? (close(), onClear()) : close())} disabled={busy}>
              {report ? 'Done' : 'Cancel'}
            </Button>
            {!report && (
              <Button type="button" variant={pending?.destructive ? 'destructive' : 'primary'} onClick={() => void run()} isLoading={busy} disabled={busy}>
                {pending?.label}
              </Button>
            )}
          </div>
        }
      >
        <div className="space-y-3">
          {!report && pending?.reason && (
            <Textarea label="Reason (optional, kept in the audit log)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={2} />
          )}
          {error && <Alert tone="danger" title="Could not run the action" body={error} />}
          {report && (
            <>
              <Alert
                tone={report.failed ? 'warning' : 'success'}
                title={`${report.ok} of ${report.total} done`}
                body={report.failed ? `${report.failed} could not be changed:` : undefined}
              />
              <ul className="max-h-56 overflow-y-auto space-y-1 text-[13px]">
                {report.results
                  .filter((r) => !r.ok)
                  .map((r) => (
                    <li key={r.id} className="text-text-secondary">
                      <span className="font-mono text-[12px] text-text-muted">{r.id.slice(0, 8)}</span> · {r.error}
                    </li>
                  ))}
              </ul>
            </>
          )}
        </div>
      </Dialog>
    </div>
  );
}

/** Header checkbox for "select all on this page". */
export function SelectAllCheckbox({ checked, indeterminate, onChange, disabled }: { checked: boolean; indeterminate: boolean; onChange: () => void; disabled?: boolean }) {
  return (
    <input
      type="checkbox"
      aria-label="Select all"
      className="w-4 h-4 rounded-xs border-border-input accent-[var(--brand-accent)] cursor-pointer"
      checked={checked}
      disabled={disabled}
      ref={(el) => {
        if (el) el.indeterminate = indeterminate;
      }}
      onChange={onChange}
    />
  );
}

/** Row checkbox. */
export function RowCheckbox({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <input
      type="checkbox"
      aria-label={`Select ${label}`}
      className="w-4 h-4 rounded-xs border-border-input accent-[var(--brand-accent)] cursor-pointer"
      checked={checked}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}
