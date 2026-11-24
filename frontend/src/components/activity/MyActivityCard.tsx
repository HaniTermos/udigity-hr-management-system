'use client';

import React from 'react';
import useSWR from 'swr';
import { Card } from '@/components/ui/Card';
import { Table, TableContainer, TBody, TD, TH, THead, TR } from '@/components/ui/Table';
import { activityPaths, getMyActivity } from '@/lib/api/activity';

/** My Day: the signed-in user's own counters (today / week / month). Rows that are 0 in all periods are hidden. */
export function MyActivityCard() {
  const { data, error } = useSWR(activityPaths.me, getMyActivity, { refreshInterval: 60_000 });
  if (error || !data) return null;
  const rows = data.metrics.filter((m) => (data.today[m.key] ?? 0) + (data.week[m.key] ?? 0) + (data.month[m.key] ?? 0) > 0);
  return (
    <Card className="p-4 space-y-3">
      <div>
        <h2 className="text-base font-semibold text-text-primary">My activity</h2>
        <p className="text-xs text-text-muted">What you added or completed yourself. Week starts Monday.</p>
      </div>
      {rows.length === 0 ? (
        <p className="text-[13px] text-text-secondary">Nothing recorded this month yet.</p>
      ) : (
        <TableContainer>
          <Table>
            <THead>
              <tr>
                <TH>Activity</TH>
                <TH className="text-right">Today</TH>
                <TH className="text-right">This week</TH>
                <TH className="text-right">This month</TH>
              </tr>
            </THead>
            <TBody>
              {rows.map((m) => (
                <TR key={m.key}>
                  <TD>{m.label}</TD>
                  <TD numeric>{data.today[m.key] ?? 0}</TD>
                  <TD numeric>{data.week[m.key] ?? 0}</TD>
                  <TD numeric>{data.month[m.key] ?? 0}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </TableContainer>
      )}
    </Card>
  );
}
