'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { AppShell } from '@/components/layout/AppShell';
import { ACTIONS } from '@/lib/actions';
import { ApiError } from '@/lib/api/client';
import { createCategory, deactivateCategory, deleteCategory, updateCategory, type CategoryRow } from '@/lib/api/businesses';
import { Button } from '@/components/ui/Button';
import { NoticeAccess } from '@/components/ui/NoticeAccess';
import { SearchInput, Select } from '@/components/ui/Input';
import { ListSummary, countActiveFilters } from '@/components/ui/ListSummary';
import { useToast } from '@/components/ui/Toast';
import { BulkBar, useRowSelection } from '@/components/datatools/BulkBar';
import { ExportButton } from '@/components/datatools/ExportButton';
import { ImportButton } from '@/components/datatools/ImportButton';
import { runBulk } from '@/lib/api/datatools';
import { ErrorState } from '@/components/businesses/AsyncState';
import { AddCategoryCard, DeleteCategoryDialog } from '@/components/businesses/CategoryPanels';
import { CategoryTable } from '@/components/businesses/CategoryTable';
import { useBusinessAccess, useCategories } from '@/components/businesses/hooks';
import { PageHeader } from '@/components/businesses/PageHeader';

/**
 * SCR-DE-007 "Data Entry denied": a full-page state for anyone who can manage no category. Never shows the list.
 * The server refuses create/rename/deactivate with 403 FORBIDDEN_ROLE for these roles (backend businesses/routes.ts).
 */
function CategoriesDenied() {
  return (
    <div className="w-full flex flex-col items-center gap-6 py-16">
      <NoticeAccess
        type="permission-denied"
        size="page"
        title="You cannot manage categories"
        body="Category management is for the Owner. Pick an existing category, or choose “Other” and suggest a new one in the notes."
        action={
          <Link href="/businesses">
            <Button variant="secondary">Back to businesses</Button>
          </Link>
        }
      />
    </div>
  );
}

/** SCR-DE-007 Categories. Owner manages; everyone else sees the denied state until DEC-015 decides. */
function CategoriesContent() {
  const toast = useToast();
  const { allowed } = useBusinessAccess();
  // The `/me` capabilities mirror the server guards (matrix rows 3.5: Owner only under the DEC-015 default CA-A).
  const canManage = allowed(ACTIONS.categoryRename);
  const canAdd = allowed(ACTIONS.categoryCreate);
  const canAny = canManage || canAdd || allowed(ACTIONS.categoryDeactivate);
  const { data, error, isLoading, mutate } = useCategories();

  const [addParent, setAddParent] = useState('');
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string>();
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameSaving, setRenameSaving] = useState(false);
  const [renameError, setRenameError] = useState<string>();
  const [removing, setRemoving] = useState<CategoryRow | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string>();
  const [nameQ, setNameQ] = useState('');
  const [statusF, setStatusF] = useState<'' | 'active' | 'inactive'>('');
  const canBulk = allowed(ACTIONS.dataBulk);
  const shownRows = (data ?? []).filter(
    (c) =>
      // Searching a main category also shows its sub-categories.
      (!nameQ.trim() || [c.name, c.parentName ?? ''].some((n) => n.toLowerCase().includes(nameQ.trim().toLowerCase()))) &&
      (statusF === '' || (statusF === 'active' ? c.active : !c.active)),
  );
  const selection = useRowSelection(shownRows.filter((c) => !c.system).map((c) => c.id));

  async function reactivate(row: CategoryRow) {
    try {
      const r = await runBulk('categories', [row.id], 'activate');
      await mutate();
      if (r.failed) toast.show({ tone: 'error', title: `Could not reactivate ${row.name}`, body: r.results[0]?.error });
      else toast.show({ tone: 'success', title: `${row.name} reactivated` });
    } catch (err) {
      toast.show({ tone: 'error', title: `Could not reactivate ${row.name}`, body: err instanceof ApiError ? err.message : undefined });
    }
  }

  const fieldMessage = (err: unknown, fallback: string) => {
    if (err instanceof ApiError) {
      const named = err.fieldErrors.name?.[0] ?? err.fieldErrors.parentId?.[0] ?? err.fieldErrors.moveToId?.[0];
      return named ?? err.message;
    }
    return fallback;
  };

  const handleAdd = async (name: string, parentId: string | null) => {
    setAdding(true);
    setAddError(undefined);
    try {
      await createCategory(name, parentId);
      await mutate();
      toast.show({ tone: 'success', title: parentId ? 'Sub-category added' : 'Category added', body: name });
      return true;
    } catch (err) {
      setAddError(
        err instanceof ApiError && (err.code === 'PERMISSION_DENIED' || err.code === 'FORBIDDEN_ROLE')
          ? 'Only the Owner can add categories.'
          : fieldMessage(err, 'We could not add this category. Try again.')
      );
      return false;
    } finally {
      setAdding(false);
    }
  };

  const handleRename = async (id: string, name: string, parentId: string | null) => {
    const row = data?.find((c) => c.id === id);
    setRenameSaving(true);
    setRenameError(undefined);
    try {
      await updateCategory(id, { name, parentId, version: row?.version ?? 1 });
      await mutate();
      setRenamingId(null);
      toast.show({ tone: 'success', title: 'Category saved', body: name });
    } catch (err) {
      setRenameError(fieldMessage(err, 'We could not save this category. Try again.'));
    } finally {
      setRenameSaving(false);
    }
  };

  const handleDelete = async (row: CategoryRow, moveToId: string | null) => {
    setRemoveBusy(true);
    setRemoveError(undefined);
    try {
      const { moved } = await deleteCategory(row.id, row.version, moveToId);
      if (addParent === row.id) setAddParent('');
      await mutate();
      setRemoving(null);
      toast.show({
        tone: 'success',
        title: `${row.name} deleted`,
        body: moved ? `${moved} ${moved === 1 ? 'business' : 'businesses'} moved to ${data?.find((c) => c.id === moveToId)?.name ?? 'the new category'}` : undefined,
      });
    } catch (err) {
      // Counts or versions may be out of date: reload so the dialog shows the current state.
      await mutate();
      setRemoveError(fieldMessage(err, 'That did not go through.'));
    } finally {
      setRemoveBusy(false);
    }
  };

  const handleDeactivate = async (row: CategoryRow) => {
    setRemoveBusy(true);
    setRemoveError(undefined);
    try {
      await deactivateCategory(row.id, row.version);
      await mutate();
      setRemoving(null);
      toast.show({ tone: 'success', title: 'Category deactivated', body: row.name });
    } catch (err) {
      setRemoveError(fieldMessage(err, 'That did not go through.'));
    } finally {
      setRemoveBusy(false);
    }
  };

  if (!allowed(ACTIONS.categoryList)) return <NoticeAccess type="permission-denied" />;
  if (!canAny) return <CategoriesDenied />;

  return (
    <div className="space-y-4 max-w-[1200px] mx-auto">
      <PageHeader
        title="Categories"
        subtitle={canManage ? 'Businesses pick one main category or sub-category from this list. Names are unique, including inactive ones.' : 'Businesses pick one category from this list. You see active categories only.'}
      />

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-4 items-start">
        <div className="flex flex-col gap-3 min-w-0">
          <div className="flex flex-col sm:flex-row sm:items-end gap-3">
            <SearchInput
              label="Search categories"
              placeholder="Search categories"
              value={nameQ}
              onChange={(e) => setNameQ(e.target.value)}
              wrapperClassName="sm:max-w-sm"
            />
            {canManage && (
              <Select
                aria-label="Filter by status"
                value={statusF}
                onChange={(e) => setStatusF(e.target.value as typeof statusF)}
                options={[
                  { value: '', label: 'All statuses' },
                  { value: 'active', label: 'Active' },
                  { value: 'inactive', label: 'Inactive' },
                ]}
                wrapperClassName="sm:w-44"
              />
            )}
          </div>
          <ListSummary
            total={data ? shownRows.length : undefined}
            loading={isLoading}
            noun={['category', 'categories']}
            activeFilters={countActiveFilters({ q: nameQ.trim(), status: statusF })}
            onClear={() => {
              setNameQ('');
              setStatusF('');
            }}
          >
            <ExportButton entity="categories" filters={{ status: statusF }} />
            <ImportButton entity="categories" noun="categories" onDone={() => void mutate()} />
          </ListSummary>
          <BulkBar
            entity="categories"
            selected={selection.selected}
            noun={['category', 'categories']}
            onClear={selection.clear}
            onDone={() => void mutate()}
            actions={[
              { action: 'deactivate', label: 'Deactivate', destructive: true, confirm: 'Deactivated categories can no longer be picked for businesses; existing businesses keep them.' },
              { action: 'activate', label: 'Reactivate', confirm: 'Reactivated categories can be picked again. A name already used by an active category is skipped.' },
            ]}
          />
          <CategoryTable
            selection={canBulk ? selection : undefined}
            onReactivate={canBulk ? (row) => void reactivate(row) : undefined}
            rows={shownRows}
            all={data ?? []}
            onAddSub={
              canAdd
                ? (row) => {
                    setAddError(undefined);
                    setAddParent(row.id);
                    document.getElementById('new-category-name')?.focus();
                  }
                : undefined
            }
            loading={isLoading}
            error={error ? <ErrorState error={error} onRetry={() => mutate()} /> : undefined}
            canManage={canManage}
            renamingId={renamingId}
            renameSaving={renameSaving}
            renameError={renameError}
            onStartRename={(id) => {
              setRenameError(undefined);
              setRenamingId(id);
            }}
            onCancelRename={() => setRenamingId(null)}
            onRename={handleRename}
            onDelete={(row) => {
              setRemoveError(undefined);
              setRemoving(row);
            }}
          />
          {canManage && (
            <p className="flex flex-wrap items-center gap-2 text-[13px] leading-[18px] text-text-secondary">
              <span>Delete… removes a category for good. If it has businesses, you choose where to move them first.</span>
            </p>
          )}
        </div>

        <div className="flex flex-col gap-4">
          {canAdd && (
          <AddCategoryCard
            rows={data ?? []}
            parentId={addParent}
            onParentChange={setAddParent}
            saving={adding}
            serverError={addError}
            onEdit={() => setAddError(undefined)}
            onAdd={handleAdd}
          />
          )}
        </div>
      </div>

      {removing && (
        <DeleteCategoryDialog
          key={removing.id}
          category={data?.find((c) => c.id === removing.id) ?? removing}
          rows={data ?? []}
          busy={removeBusy}
          error={removeError}
          onClose={() => setRemoving(null)}
          onDelete={handleDelete}
          onDeactivate={handleDeactivate}
        />
      )}
    </div>
  );
}

export default function CategoriesPage() {
  return (
    <AppShell>
      <CategoriesContent />
    </AppShell>
  );
}
