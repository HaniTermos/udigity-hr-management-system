import type { CategoryRow } from '@/lib/api/businesses';

/** "Restaurants › Cafés" for a sub-category, the plain name for a main category. */
export const categoryPath = (name: string, parent?: string | null) => (parent ? `${parent} › ${name}` : name);

/** Main categories A–Z, each followed by its sub-categories A–Z. A sub-category whose parent is not in `rows` stays in the list. */
export function inTreeOrder(rows: CategoryRow[], direction: 1 | -1 = 1): CategoryRow[] {
  const byName = (a: CategoryRow, b: CategoryRow) => a.name.localeCompare(b.name) * direction;
  const ids = new Set(rows.map((r) => r.id));
  const isTop = (r: CategoryRow) => !r.parentId || !ids.has(r.parentId);
  return rows
    .filter(isTop)
    .sort(byName)
    .flatMap((top) => [top, ...rows.filter((r) => r.parentId === top.id).sort(byName)]);
}

/** Options for a category picker: active ones, labelled with their main category. */
export const categoryChoices = (rows: CategoryRow[] | undefined) =>
  inTreeOrder((rows ?? []).filter((c) => c.active)).map((c) => ({ id: c.id, name: categoryPath(c.name, c.parentName) }));

/** Why a new name is refused, or undefined when it is free. Inactive categories keep their name. */
export function nameClash(rows: CategoryRow[], name: string): string | undefined {
  const other = rows.find((r) => r.name.toLowerCase() === name.trim().toLowerCase());
  if (!other) return undefined;
  return other.active
    ? 'A category with this name already exists.'
    : 'An inactive category has this name. Delete or rename it first.';
}

/** Categories that may hold sub-categories: active main ones, except "Other". */
export const parentChoices = (rows: CategoryRow[], exceptId?: string) =>
  inTreeOrder(rows.filter((c) => c.active && !c.system && !c.parentId && c.id !== exceptId));
