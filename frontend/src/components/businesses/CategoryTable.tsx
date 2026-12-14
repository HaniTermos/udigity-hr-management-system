'use client';

import React, { useState } from 'react';
import type { CategoryRow } from '@/lib/api/businesses';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { StateView } from '@/components/ui/State';
import { Table, TBody, TD, TH, THead, TR } from '@/components/ui/Table';
import { ListSkeleton } from './AsyncState';
import { inTreeOrder, parentChoices } from './categoryTree';
import { formatDay } from './format';
import { RowCheckbox, SelectAllCheckbox, type RowSelection } from '@/components/datatools/BulkBar';

function EditCell({
  row,
  all,
  taken,
  saving,
  error,
  onSave,
  onCancel,
}: {
  row: CategoryRow;
  all: CategoryRow[];
  taken: (name: string) => boolean;
  saving: boolean;
  error?: string;
  onSave: (name: string, parentId: string | null) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(row.name);
  const [parentId, setParentId] = useState(row.parentId ?? '');
  const hasSubs = all.some((c) => c.parentId === row.id);
  const parents = parentChoices(all, row.id);
  const trimmed = name.trim();
  const changed = trimmed !== row.name || parentId !== (row.parentId ?? '');
  const clash = trimmed.toLowerCase() !== row.name.toLowerCase() && taken(trimmed);
  const message = error ?? (clash ? 'A category with this name already exists.' : undefined);
  return (
    <form
      className="flex flex-wrap items-start gap-2 py-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (trimmed && !clash && changed) onSave(trimmed, parentId || null);
      }}
    >
      <Input
        aria-label={`New name for ${row.name}`}
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        error={message}
        wrapperClassName="min-w-[160px] flex-1"
      />
      <Select
        aria-label={`Main category of ${row.name}`}
        value={parentId}
        onChange={(e) => setParentId(e.target.value)}
        disabled={hasSubs}
        helperText={hasSubs ? 'Has sub-categories, so it stays a main category.' : undefined}
        options={[
          { value: '', label: 'Main category' },
          ...(row.parentId && !parents.some((p) => p.id === row.parentId) ? [{ value: row.parentId, label: `Under: ${row.parentName}` }] : []),
          ...parents.map((p) => ({ value: p.id, label: `Under: ${p.name}` })),
        ]}
        wrapperClassName="flex-1"
      />
      <Button type="submit" size="sm" className="mt-1" isLoading={saving} disabled={!trimmed || clash || !changed}>
        Save
      </Button>
      <Button type="button" size="sm" variant="ghost" className="mt-1" onClick={onCancel} disabled={saving}>
        Cancel
      </Button>
    </form>
  );
}

/** SCR-DE-007 category table: main categories with their sub-categories under them; Edit / Add sub-category / Remove… (Owner). */
export function CategoryTable({
  rows,
  all,
  loading,
  error,
  canManage,
  renamingId,
  renameSaving,
  renameError,
  onStartRename,
  onCancelRename,
  onRename,
  onRemove,
  onAddSub,
  onReactivate,
  selection,
}: {
  rows: CategoryRow[];
  /** Every category, also those the filters hide (parents, name check, totals). */
  all: CategoryRow[];
  loading?: boolean;
  error?: React.ReactNode;
  canManage: boolean;
  renamingId: string | null;
  renameSaving: boolean;
  renameError?: string;
  onStartRename: (id: string) => void;
  onCancelRename: () => void;
  onRename: (id: string, name: string, parentId: string | null) => void;
  onRemove: (row: CategoryRow) => void;
  /** Start a new sub-category under this main category. */
  onAddSub?: (row: CategoryRow) => void;
  /** Owner: bring an inactive category back (data tools). */
  onReactivate?: (row: CategoryRow) => void;
  /** Row checkboxes for bulk actions (Owner with data.bulk). */
  selection?: RowSelection;
}) {
  const [order, setOrder] = useState<'ascending' | 'descending'>('ascending');
  const sorted = inTreeOrder(rows, order === 'ascending' ? 1 : -1);
  const shown = new Set(rows.map((r) => r.id));
  const inSubs = (id: string) => all.reduce((n, c) => (c.parentId === id ? n + c.businessCount : n), 0);
  const taken = (name: string) => all.some((r) => r.name.toLowerCase() === name.toLowerCase());

  return (
    <div className="w-full overflow-hidden rounded-xl border border-border-default bg-surface-default">
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Categories table (scrolls sideways)">
        <Table aria-label="Categories">
          <THead>
            <tr>
              {selection && (
                <TH className="w-10">
                  <SelectAllCheckbox checked={selection.allSelected} indeterminate={selection.someSelected} onChange={selection.toggleAll} />
                </TH>
              )}
              <TH sort={order} onSort={() => setOrder((o) => (o === 'ascending' ? 'descending' : 'ascending'))}>
                Category
              </TH>
              <TH align="right">Businesses</TH>
              <TH>Status</TH>
              <TH>Last changed</TH>
              <TH>{canManage ? 'Actions' : <span className="sr-only">Actions</span>}</TH>
            </tr>
          </THead>
          <TBody>
            {sorted.map((c) => (
              <TR key={c.id} selected={selection?.isSelected(c.id)}>
                {selection && (
                  <TD>
                    {!c.system && <RowCheckbox label={c.name} checked={selection.isSelected(c.id)} onChange={(on) => selection.toggle(c.id, on)} />}
                  </TD>
                )}
                <TD className="min-w-[200px]">
                  {renamingId === c.id ? (
                    <EditCell
                      row={c}
                      all={all}
                      taken={taken}
                      saving={renameSaving}
                      error={renameError}
                      onSave={(name, parentId) => onRename(c.id, name, parentId)}
                      onCancel={onCancelRename}
                    />
                  ) : c.parentId ? (
                    <div className="flex items-start gap-2 pl-5">
                      <span aria-hidden="true" className="text-text-muted">
                        ↳
                      </span>
                      <span>
                        {c.name}
                        <span className={shown.has(c.parentId) ? 'sr-only' : 'block text-[13px] leading-[18px] text-text-muted'}> Sub-category of {c.parentName}</span>
                      </span>
                    </div>
                  ) : (
                    <span className="font-medium">{c.name}</span>
                  )}
                </TD>
                <TD numeric>
                  {c.businessCount}
                  {inSubs(c.id) > 0 && (
                    <span className="block text-[13px] leading-[18px] text-text-muted whitespace-nowrap">+{inSubs(c.id)} in sub-categories</span>
                  )}
                </TD>
                <TD>
                  <Badge tone={c.active ? 'success' : 'neutral'}>{c.active ? 'Active' : 'Inactive'}</Badge>
                </TD>
                <TD meta={formatDay(c.lastChangedAt)}>{c.lastChangedBy ?? '—'}</TD>
                <TD>
                  {canManage && renamingId !== c.id && (
                    <div className="flex items-center gap-3 whitespace-nowrap text-[13px]">
                      {c.system ? (
                        <Badge tone="neutral">Built in</Badge>
                      ) : (
                        <Button variant="link" onClick={() => onStartRename(c.id)} aria-label={`Edit ${c.name}`}>
                          Edit
                        </Button>
                      )}
                      {c.active && !c.system && !c.parentId && onAddSub && (
                        <Button variant="link" onClick={() => onAddSub(c)} aria-label={`Add a sub-category to ${c.name}`}>
                          Add sub
                        </Button>
                      )}
                      {!c.active && !c.system && onReactivate && (
                        <Button variant="link" onClick={() => onReactivate(c)} aria-label={`Reactivate ${c.name}`}>
                          Reactivate
                        </Button>
                      )}
                      {c.active && !c.system && (
                        <Button variant="link" onClick={() => onRemove(c)} aria-label={`Remove ${c.name}…`}>
                          Remove…
                        </Button>
                      )}
                    </div>
                  )}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </div>
      {loading && rows.length === 0 && <ListSkeleton rows={7} />}
      {error}
      {!loading && !error && rows.length === 0 && (
        <StateView type="empty" title="No categories yet" body="Categories you add appear here, and businesses pick one from this list." />
      )}
    </div>
  );
}
