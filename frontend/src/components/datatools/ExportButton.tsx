'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { useToast } from '@/components/ui/Toast';
import { StepUpDialog } from '@/components/owner/StepUpDialog';
import { ACTIONS } from '@/lib/actions';
import { ApiError } from '@/lib/api/client';
import { rateLimitMessage } from '@/lib/api/rateLimit';
import { exportList, saveFile, type ExportEntity, type ExportFilters, type SheetFormat } from '@/lib/api/datatools';
import { useCapability } from '@/lib/hooks/useCapability';

function stepUpMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'INVALID_2FA_TOKEN') return 'That code is not right. Enter the current code from your authenticator app.';
    if (err.code === 'TOO_MANY_ATTEMPTS' || err.code === 'RATE_LIMITED') return rateLimitMessage(err.retryAfterSeconds);
    return err.message;
  }
  return 'Could not verify the code. Try again.';
}

/**
 * "Export" on an Owner list: Excel (.xlsx) or CSV of every record matching the page's current filters (up to the
 * server cap). Needs a fresh 2FA code once every 10 minutes, like report exports. Hidden without `data.export`.
 */
export function ExportButton({ entity, filters, label = 'Export' }: { entity: ExportEntity; filters: ExportFilters; label?: string }) {
  const allowed = useCapability(ACTIONS.dataExport);
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stepUp, setStepUp] = useState<{ format: SheetFormat; error: string | null } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  if (!allowed) return null;

  async function run(format: SheetFormat, totpCode?: string) {
    setOpen(false);
    setBusy(true);
    try {
      const file = await exportList(entity, format, filters, totpCode);
      saveFile(file, `${entity}.${format}`);
      setStepUp(null);
      toast.show({
        tone: file.truncated ? 'warning' : 'success',
        title: file.rowCount === null ? 'Export downloaded' : `Exported ${file.rowCount.toLocaleString()} ${file.rowCount === 1 ? 'row' : 'rows'}`,
        body: file.truncated ? 'The export reached the row limit. Narrow the filters and export again for the rest.' : undefined,
      });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'STEP_UP_REQUIRED') {
        setStepUp({ format, error: null });
      } else if (totpCode !== undefined) {
        setStepUp({ format, error: stepUpMessage(err) });
        throw err;
      } else {
        toast.show({ tone: 'error', title: 'Export failed', body: err instanceof ApiError ? err.message : 'Try again.' });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative" ref={menuRef}>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        isLoading={busy}
        disabled={busy}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        leadingIcon={<Icon name="download" size={16} />}
      >
        {label}
      </Button>
      {open && (
        <div role="menu" className="absolute right-0 z-30 mt-1 w-44 rounded-lg border border-border-default bg-surface-default p-1 shadow-elevation-2">
          {(['xlsx', 'csv'] as const).map((f) => (
            <button
              key={f}
              type="button"
              role="menuitem"
              className="w-full rounded-md px-3 py-2 text-left text-[13px] text-text-primary hover:bg-surface-hover"
              onClick={() => void run(f)}
            >
              {f === 'xlsx' ? 'Excel (.xlsx)' : 'CSV (.csv)'}
            </button>
          ))}
        </div>
      )}
      <StepUpDialog
        isOpen={stepUp !== null}
        onClose={() => setStepUp(null)}
        title="Confirm the export"
        description="Exports contain personal data. Enter the 6-digit code from your authenticator app. You won't be asked again for 10 minutes."
        submitLabel="Verify and export"
        error={stepUp?.error ?? null}
        onSubmit={(code) => run(stepUp!.format, code)}
      />
    </div>
  );
}
