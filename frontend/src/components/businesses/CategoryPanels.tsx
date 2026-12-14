'use client';

import React, { useState } from 'react';
import type { CategoryRow } from '@/lib/api/businesses';
import { Button } from '@/components/ui/Button';
import { CardSection } from '@/components/ui/Card';
import { Dialog } from '@/components/ui/Dialog';
import { Input, Select } from '@/components/ui/Input';
import { parentChoices } from './categoryTree';

/** Right column of SCR-DE-007: Add category card and the two pending-policy blocks. */
export function AddCategoryCard({
  rows,
  parentId,
  onParentChange,
  saving,
  serverError,
  onAdd,
  onEdit,
}: {
  /** Every category, including inactive ones. */
  rows: CategoryRow[];
  /** Main category the new one goes under; '' = it is a main category. */
  parentId: string;
  onParentChange: (id: string) => void;
  saving: boolean;
  serverError?: string;
  onAdd: (name: string, parentId: string | null) => Promise<boolean>;
  onEdit?: () => void;
}) {
  const [name, setName] = useState('');
  const trimmed = name.trim();
  const clash = !!trimmed && rows.some((r) => r.name.toLowerCase() === trimmed.toLowerCase());
  const error = clash ? 'A category with this name already exists.' : serverError;

  return (
    <CardSection title="Add category" subtitle="Only the Owner adds, renames and deactivates categories.">
      <form
        className="flex flex-col gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!trimmed || clash) return;
          if (await onAdd(trimmed, parentId || null)) setName('');
        }}
      >
        <Input
          id="new-category-name"
          label="Category name"
          required
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            onEdit?.();
          }}
          error={error}
          helperText="Checked against all categories, including inactive ones."
          maxLength={80}
          autoComplete="off"
        />
        <Select
          label="Under"
          value={parentId}
          onChange={(e) => {
            onParentChange(e.target.value);
            onEdit?.();
          }}
          options={[{ value: '', label: 'None (main category)' }, ...parentChoices(rows).map((c) => ({ value: c.id, label: c.name }))]}
          helperText="Choose a main category to make this a sub-category."
        />
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setName('');
              onParentChange('');
            }}
            disabled={(!name && !parentId) || saving}
          >
            Clear
          </Button>
          <Button type="submit" isLoading={saving} disabled={!trimmed || clash}>
            {parentId ? 'Add sub-category' : 'Add category'}
          </Button>
        </div>
      </form>
    </CardSection>
  );
}

/**
 * "Remove…" opens the removal-rule check; the rule itself is pending. A category in use cannot be removed and has no
 * Remove action. An unused category can only be deactivated (CR-1), shown as a demonstration alternative.
 */
export function RemoveCategoryDialog({
  category,
  activeSubs,
  busy,
  error,
  onClose,
  onDeactivate,
}: {
  category: CategoryRow | null;
  /** Active sub-categories under it: they must be deactivated or moved first. */
  activeSubs: number;
  busy: boolean;
  error?: string;
  onClose: () => void;
  onDeactivate: (row: CategoryRow) => void;
}) {
  if (!category) return null;
  const inUse = category.businessCount > 0 || activeSubs > 0;
  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={inUse ? 'In use — cannot remove' : `Deactivate ${category.name}?`}
      description={
        activeSubs > 0
          ? `${category.name} has ${activeSubs} active ${activeSubs === 1 ? 'sub-category' : 'sub-categories'}. Remove or move ${activeSubs === 1 ? 'it' : 'them'} first.`
          : inUse
          ? `${category.name} is used by ${category.businessCount} ${category.businessCount === 1 ? 'business' : 'businesses'}.`
          : `${category.name} is not used by any business.`
      }
      maxWidth="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            {inUse ? 'Close' : 'Cancel'}
          </Button>
          {!inUse && (
            <Button variant="destructive" isLoading={busy} onClick={() => onDeactivate(category)}>
              Deactivate
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {error && (
          <p role="alert" className="text-[13px] leading-[18px] font-medium text-status-danger-fg">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
