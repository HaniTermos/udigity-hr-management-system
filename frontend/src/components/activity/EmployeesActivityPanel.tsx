'use client';

import React, { useState } from 'react';
import useSWR from 'swr';
import { DateInput, Select } from '@/components/ui/Input';
import { ListSummary, countActiveFilters } from '@/components/ui/ListSummary';
import { StateView } from '@/components/ui/State';
import { Table, TableContainer, TBody, TD, TH, THead, TR } from '@/components/ui/Table';
import { activityPaths, getEmployeesActivity } from '@/lib/api/activity';
import { formatRoleName } from '@/components/owner/format';

/** Owner: what each employee added or completed in a period (Employees page). */
export function EmployeesActivityPanel() {
  const [period, setPeriod] = useState<'today' | 'week' | 'month' | 'custom'>('month');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [hideZero, setHideZero] = useState(true);
  const q = period === 'custom' ? (from && to ? { from, to } : null) : { period };
  const { data, error, isLoading } = useSWR(q ? activityPaths.employees(q) : null, () => getEmployeesActivity(q!));

  const metrics = data?.metrics ?? [];
  const rows = (data?.items ?? []).filter((r) => !hideZero || metrics.some((m) => (r[m.key] as number) > 0));

  return (
    <section className="space-y-3 pt-6" aria-labelledby="emp-activity">
      <div>
        <h2 id="emp-activity" className="text-lg font-semibold text-text-primary">
          Activity per employee
        </h2>
        <p className="text-xs text-text-muted">Who added or completed what. Counted by the person who did it, in company time.</p>
      </div>
      <div className="flex flex-col sm:flex-row sm:items-end gap-3">
        <Select
          label="Period"
          value={period}
          onChange={(e) => setPeriod(e.target.value as typeof period)}
          options={[
            { value: 'today', label: 'Today' },
            { value: 'week', label: 'This week' },
            { value: 'month', label: 'This month' },
            { value: 'custom', label: 'Custom dates' },
          ]}
          wrapperClassName="sm:w-44"
        />
        {period === 'custom' && (
          <>
            <DateInput label="From" value={from} onChange={(e) => setFrom(e.target.value)} />
            <DateInput label="To" value={to} onChange={(e) => setTo(e.target.value)} />
          </>
        )}
        <label className="inline-flex items-center gap-2 text-sm text-text-secondary sm:pb-2">
          <input type="checkbox" checked={hideZero} onChange={(e) => setHideZero(e.target.checked)} /> Hide employees with no activity
        </label>
      </div>
      <ListSummary
        total={data ? rows.length : undefined}
        loading={isLoading}
        noun={['employee', 'employees']}
        activeFilters={countActiveFilters({ period, hideZero }, { period: 'month', hideZero: true })}
        onClear={() => {
          setPeriod('month');
          setHideZero(true);
        }}
      />
      {error ? (
        <StateView type="error" size="inline" title="Could not load activity" />
      ) : data && rows.length === 0 ? (
        <StateView type="empty" size="inline" title="No activity in this period" />
      ) : data ? (
        <TableContainer>
          <Table>
            <THead>
              <tr>
                <TH>Employee</TH>
                {metrics.map((m) => (
                  <TH key={m.key} className="text-right">
                    {m.label}
                  </TH>
                ))}
              </tr>
            </THead>
            <TBody>
              {rows.map((r) => (
                <TR key={r.employeeId}>
                  <TD meta={formatRoleName(r.role)}>{r.fullName}</TD>
                  {metrics.map((m) => (
                    <TD key={m.key} numeric>
                      {(r[m.key] as number) || '—'}
                    </TD>
                  ))}
                </TR>
              ))}
              <TR>
                <TD className="font-semibold">Total</TD>
                {metrics.map((m) => (
                  <TD key={m.key} numeric className="font-semibold">
                    {data.totals[m.key] ?? 0}
                  </TD>
                ))}
              </TR>
            </TBody>
          </Table>
        </TableContainer>
      ) : null}
    </section>
  );
}
