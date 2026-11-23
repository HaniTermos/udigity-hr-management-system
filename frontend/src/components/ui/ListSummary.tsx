'use client';

import React from 'react';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/utils';

/**
 * One line shown next to every list's filters (all roles): how many records match, how many filters are active, and
 * a "Clear filters" button. Counts come from the server (`Page.total`, counted after the user's access rules), so a
 * user only ever sees the number of records they are allowed to see.
 */
export function ListSummary({
  total,
  noun,
  activeFilters = 0,
  onClear,
  loading,
  shown,
  className,
  children,
}: {
  /** Matching records (server total). `undefined` while loading. */
  total: number | undefined;
  /** [singular, plural], e.g. ['employee', 'employees']. */
  noun: [string, string];
  /** Number of filters that differ from their default. */
  activeFilters?: number;
  onClear?: () => void;
  loading?: boolean;
  /** When the page shows fewer rows than `total` (a cap), e.g. "first 100". */
  shown?: number;
  className?: string;
  /** Extra controls on the right (Export, Import, bulk bar). */
  children?: React.ReactNode;
}) {
  const label =
    total === undefined ? (loading ? 'Counting…' : '') : `${total.toLocaleString()} ${total === 1 ? noun[0] : noun[1]}`;
  return (
    <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px]', className)}>
      <span className="font-semibold text-text-primary" aria-live="polite">
        {label}
        {shown !== undefined && total !== undefined && shown < total ? (
          <span className="font-normal text-text-muted"> · showing first {shown.toLocaleString()}</span>
        ) : null}
      </span>
      {activeFilters > 0 && (
        <span className="inline-flex items-center rounded-full bg-surface-selected px-2 py-0.5 text-[12px] font-medium text-text-primary">
          {activeFilters} {activeFilters === 1 ? 'filter' : 'filters'} on
        </span>
      )}
      {activeFilters > 0 && onClear && (
        <Button type="button" variant="link" onClick={onClear}>
          Clear filters
        </Button>
      )}
      {children ? <span className="ml-auto flex flex-wrap items-center gap-2">{children}</span> : null}
    </div>
  );
}

/** Number of entries in `values` that are set and differ from `defaults` (missing default = empty). */
export function countActiveFilters(values: Record<string, unknown>, defaults: Record<string, unknown> = {}): number {
  let n = 0;
  for (const [k, v] of Object.entries(values)) {
    const d = defaults[k];
    const empty = v === undefined || v === null || v === '' || v === false || (Array.isArray(v) && v.length === 0);
    if (d === undefined ? !empty : v !== d) n++;
  }
  return n;
}
