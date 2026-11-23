import { api } from './client';

/** Owner-only automatic records (backend modules/datatools/recurring.ts). */
export const automationsPaths = {
  list: '/api/data/recurring',
  rule: (id: string) => `/api/data/recurring/${id}`,
  run: '/api/data/recurring/run',
} as const;

export type RuleFrequency = 'daily' | 'weekly' | 'monthly' | 'quarterly';

export interface RecurringRule {
  id: string;
  name: string;
  entity: 'target' | 'work_item';
  template: Record<string, unknown>;
  frequency: RuleFrequency;
  weekday: number | null;
  monthDay: number | null;
  nextRunOn: string;
  lastRunOn: string | null;
  active: boolean;
  archived: boolean;
  version: number;
  createdCount?: number;
}

export type NewRule =
  | {
      entity: 'target';
      name: string;
      template: { employeeId: string; metric: string; period: 'daily' | 'weekly' | 'monthly' | 'quarterly'; targetValue: number; territory?: string };
    }
  | {
      entity: 'work_item';
      name: string;
      template: { assigneeId: string; title: string; description?: string; dueInDays: number };
      frequency: 'daily' | 'weekly' | 'monthly';
      weekday?: number;
      monthDay?: number;
    };

export const listRules = (includeArchived = false) =>
  api.get<{ items: RecurringRule[]; total: number }>(`${automationsPaths.list}${includeArchived ? '?archived=include' : ''}`);
export const createRule = (input: NewRule) => api.post<RecurringRule>(automationsPaths.list, input);
export const updateRule = (id: string, patch: { version: number; active?: boolean; archived?: boolean; name?: string }) =>
  api.patch<RecurringRule>(automationsPaths.rule(id), patch);
export const runRulesNow = () => api.post<{ created: number; skipped: number; failed: number }>(automationsPaths.run, {});
