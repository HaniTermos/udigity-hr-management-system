'use client';

import React, { useState } from 'react';
import type { CategoryRow } from '@/lib/api/businesses';
import { Button } from '@/components/ui/Button';
import { CardSection } from '@/components/ui/Card';
import { Dialog } from '@/components/ui/Dialog';
import { Input, Select } from '@/components/ui/Input';
import { categoryChoices, nameClash, parentChoices } from './categoryTree';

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
  const clash = trimmed ? nameClash(rows, trimmed) : undefined;
  const error = clash ?? serverError;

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
          <Button type="submit" isLoading={saving} disabled={!trimmed || !!clash}>
            {parentId ? 'Add sub-category' : 'Add category'}
          </Button>
        </div>
      </form>
    </CardSection>
  );
}

/**
 * Delete a category. Empty: confirm. With businesses: first choose the category that takes them over. With
 * sub-categories: those go first. Deactivating (hide it from the pickers, keep it on its businesses) stays possible.
 * Mount with `key={category.id}` so each opening starts with no choice made.
 */
export function DeleteCategoryDialog({
  category,
  rows,
  busy,
  error,
  onClose,
  onDelete,
  onDeactivate,
}: {
  category: CategoryRow;
  rows: CategoryRow[];
  busy: boolean;
  error?: string;
  onClose: () => void;
  onDelete: (row: CategoryRow, moveToId: string | null) => void;
  onDeactivate: (row: CategoryRow) => void;
}) {
  const [moveTo, setMoveTo] = useState('');
  const subs = rows.filter((c) => c.parentId === category.id).length;
  const count = category.businessCount;
  const businesses = `${count} ${count === 1 ? 'business' : 'businesses'}`;
  const choices = categoryChoices(rows).filter((c) => c.id !== category.id);
  return (
    <Dialog
      isOpen
      onClose={onClose}
      title={`Delete ${category.name}?`}
      description={
        subs > 0
          ? `${category.name} has ${subs} ${subs === 1 ? 'sub-category' : 'sub-categories'}. Delete ${subs === 1 ? 'it' : 'them'}, or use Edit to move ${subs === 1 ? 'it' : 'them'}, first.`
          : count > 0
            ? `${category.name} has ${businesses} (archived ones count too). Choose where to move ${count === 1 ? 'it' : 'them'}. No business is deleted.`
            : `${category.name} has no businesses. Deleting it cannot be undone.`
      }
      maxWidth="sm"
      footer={
        subs > 0 ? (
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button variant="destructive" isLoading={busy} disabled={count > 0 && !moveTo} onClick={() => onDelete(category, moveTo || null)}>
              {count > 0 ? 'Move and delete' : 'Delete'}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-3">
        {subs === 0 && count > 0 && (
          <Select
            label={`Move ${businesses} to`}
            required
            value={moveTo}
            onChange={(e) => setMoveTo(e.target.value)}
            options={[{ value: '', label: 'Choose a category' }, ...choices.map((c) => ({ value: c.id, label: c.name }))]}
          />
        )}
        {subs === 0 && category.active && (
          <p className="text-[13px] leading-[18px] text-text-secondary">
            Only want to stop using it?{' '}
            <Button variant="link" onClick={() => onDeactivate(category)} disabled={busy}>
              Deactivate it instead
            </Button>
          </p>
        )}
        {error && (
          <p role="alert" className="text-[13px] leading-[18px] font-medium text-status-danger-fg">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
