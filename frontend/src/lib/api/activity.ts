import { api } from './client';

/** Activity counters (backend modules/activity). */
export interface ActivityMetric {
  key: string;
  label: string;
}
export type ActivityCounts = Record<string, number>;

export interface MyActivity {
  date: string;
  metrics: ActivityMetric[];
  today: ActivityCounts;
  week: ActivityCounts;
  month: ActivityCounts;
}

export interface EmployeesActivity {
  from: string;
  to: string;
  metrics: ActivityMetric[];
  items: ({ employeeId: string; fullName: string; role: string } & ActivityCounts)[];
  totals: ActivityCounts;
  total: number;
}

export const activityPaths = {
  me: '/api/activity/me',
  employees: (q: { period?: string; from?: string; to?: string }) => {
    const sp = new URLSearchParams(Object.entries(q).filter(([, v]) => v) as [string, string][]);
    return `/api/activity/employees${sp.toString() ? `?${sp}` : ''}`;
  },
} as const;

export const getMyActivity = () => api.get<MyActivity>(activityPaths.me);
export const getEmployeesActivity = (q: { period?: string; from?: string; to?: string }) =>
  api.get<EmployeesActivity>(activityPaths.employees(q));
