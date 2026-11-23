'use client';

import React, { useState } from 'react';
import useSWR from 'swr';
import { AppShell } from '@/components/layout/AppShell';
import { PermissionDenied } from '@/components/states/PermissionDenied';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Input, Select, Textarea } from '@/components/ui/Input';
import { ListSummary, countActiveFilters } from '@/components/ui/ListSummary';
import { StateView } from '@/components/ui/State';
import { Table, TableContainer, TBody, TD, TH, THead, TR } from '@/components/ui/Table';
import { useToast } from '@/components/ui/Toast';
import { ApiError } from '@/lib/api/client';
import { createRule, listRules, runRulesNow, updateRule, type NewRule, type RecurringRule } from '@/lib/api/automations';
import { listEmployees } from '@/lib/api/employees';
import { TARGET_METRIC_OPTIONS, targetMetricLabel } from '@/lib/api/work';
import { useCapability } from '@/lib/hooks/useCapability';
import { ACTIONS } from '@/lib/actions';

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function schedule(r: RecurringRule): string {
  if (r.entity === 'target') return { daily: 'Every working day', weekly: 'Every Monday', monthly: 'On the 1st of every month', quarterly: 'Every quarter' }[r.frequency];
  if (r.frequency === 'daily') return 'Every day';
  if (r.frequency === 'weekly') return `Every ${WEEKDAYS[(r.weekday ?? 1) - 1]}`;
  return `On day ${r.monthDay ?? 1} of every month`;
}

function what(r: RecurringRule, names: Record<string, string>): string {
  const t = r.template as Record<string, string | number>;
  if (r.entity === 'target') return `Target: ${t.targetValue} × ${targetMetricLabel(String(t.metric))} for ${names[String(t.employeeId)] ?? 'employee'}`;
  return `Work item "${t.title}" for ${names[String(t.assigneeId)] ?? 'employee'}${Number(t.dueInDays) ? `, due in ${t.dueInDays} day(s)` : ''}`;
}

export default function AutomationsPage() {
  const allowed = useCapability(ACTIONS.dataAutomate);
  const toast = useToast();
  const [status, setStatus] = useState<'' | 'active' | 'paused'>('');
  const [kind, setKind] = useState<'' | 'target' | 'work_item'>('');
  const [showArchived, setShowArchived] = useState(false);
  const [open, setOpen] = useState(false);
  const { data, error, isLoading, mutate } = useSWR(allowed ? ['automations', showArchived] : null, () => listRules(showArchived));
  const { data: emps } = useSWR(allowed ? 'automations-employees' : null, () => listEmployees({ status: 'active', pageSize: 100 }));
  const names = Object.fromEntries((emps?.items ?? []).map((e) => [e.id, e.fullName]));

  if (!allowed) {
    return (
      <AppShell>
        <PermissionDenied />
      </AppShell>
    );
  }

  const rows = (data?.items ?? []).filter(
    (r) => (!status || (status === 'active' ? r.active : !r.active)) && (!kind || r.entity === kind)
  );

  async function toggle(r: RecurringRule, patch: { active?: boolean; archived?: boolean }) {
    try {
      await updateRule(r.id, { version: r.version, ...patch });
      await mutate();
    } catch (err) {
      toast.show({ tone: 'error', title: err instanceof ApiError ? err.message : 'Could not update the rule' });
    }
  }

  async function runNow() {
    try {
      const s = await runRulesNow();
      toast.show({ tone: 'success', title: `Run finished: ${s.created} created, ${s.skipped} skipped, ${s.failed} failed` });
      await mutate();
    } catch (err) {
      toast.show({ tone: 'error', title: err instanceof ApiError ? err.message : 'Could not run the rules' });
    }
  }

  return (
    <AppShell>
      <div className="max-w-6xl mx-auto space-y-4 pb-12">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold leading-8 text-text-primary">Automations</h1>
            <p className="text-sm text-text-secondary">
              Rules that create records by themselves: recurring targets and recurring work items. Checked every hour; each rule runs once per date.
            </p>
          </div>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => void runNow()}>
              Run due rules now
            </Button>
            <Button onClick={() => setOpen(true)}>New rule</Button>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-end gap-3">
          <Select
            aria-label="Filter by status"
            value={status}
            onChange={(e) => setStatus(e.target.value as typeof status)}
            options={[
              { value: '', label: 'All statuses' },
              { value: 'active', label: 'Active' },
              { value: 'paused', label: 'Paused' },
            ]}
            wrapperClassName="sm:w-44"
          />
          <Select
            aria-label="Filter by type"
            value={kind}
            onChange={(e) => setKind(e.target.value as typeof kind)}
            options={[
              { value: '', label: 'All types' },
              { value: 'target', label: 'Targets' },
              { value: 'work_item', label: 'Work items' },
            ]}
            wrapperClassName="sm:w-44"
          />
          <label className="inline-flex items-center gap-2 text-sm text-text-secondary">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived
          </label>
        </div>
        <ListSummary
          total={data ? rows.length : undefined}
          loading={isLoading}
          noun={['rule', 'rules']}
          activeFilters={countActiveFilters({ status, kind, showArchived })}
          onClear={() => {
            setStatus('');
            setKind('');
            setShowArchived(false);
          }}
        />

        {error ? (
          <StateView type="error" title="Could not load the rules" />
        ) : rows.length === 0 && data ? (
          <StateView type="empty" title="No rules yet" body="Create a rule to add a target every month or a work item every week automatically." />
        ) : (
          <TableContainer>
            <Table>
              <THead>
                <tr>
                  <TH>Rule</TH>
                  <TH>Creates</TH>
                  <TH>Schedule</TH>
                  <TH>Next run</TH>
                  <TH>Status</TH>
                  <TH>Actions</TH>
                </tr>
              </THead>
              <TBody>
                {rows.map((r) => (
                  <TR key={r.id}>
                    <TD>
                      <div className="font-medium text-text-primary">{r.name}</div>
                      <div className="text-xs text-text-muted">{r.createdCount ?? 0} created so far</div>
                    </TD>
                    <TD className="text-text-secondary">{what(r, names)}</TD>
                    <TD className="text-text-secondary">{schedule(r)}</TD>
                    <TD className="text-text-secondary">{r.nextRunOn}</TD>
                    <TD>
                      <Badge tone={r.archived ? 'neutral' : r.active ? 'success' : 'warning'}>{r.archived ? 'Archived' : r.active ? 'Active' : 'Paused'}</Badge>
                    </TD>
                    <TD>
                      <div className="flex flex-wrap gap-2">
                        {!r.archived && (
                          <Button variant="secondary" onClick={() => void toggle(r, { active: !r.active })}>
                            {r.active ? 'Pause' : 'Resume'}
                          </Button>
                        )}
                        <Button variant="link" onClick={() => void toggle(r, { archived: !r.archived })}>
                          {r.archived ? 'Restore' : 'Archive'}
                        </Button>
                      </div>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableContainer>
        )}
      </div>
      {open && (
        <NewRuleDialog
          employees={(emps?.items ?? []).map((e) => ({ value: e.id, label: e.fullName }))}
          onClose={() => setOpen(false)}
          onCreated={async () => {
            setOpen(false);
            toast.show({ tone: 'success', title: 'Rule created' });
            await mutate();
          }}
        />
      )}
    </AppShell>
  );
}

function NewRuleDialog({
  employees,
  onClose,
  onCreated,
}: {
  employees: { value: string; label: string }[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const [entity, setEntity] = useState<'target' | 'work_item'>('target');
  const [name, setName] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [metric, setMetric] = useState<string>(TARGET_METRIC_OPTIONS[0].value);
  const [period, setPeriod] = useState<'daily' | 'weekly' | 'monthly' | 'quarterly'>('monthly');
  const [value, setValue] = useState('10');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [frequency, setFrequency] = useState<'daily' | 'weekly' | 'monthly'>('weekly');
  const [weekday, setWeekday] = useState('1');
  const [monthDay, setMonthDay] = useState('1');
  const [dueIn, setDueIn] = useState('0');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setBusy(true);
    setError(null);
    const input: NewRule =
      entity === 'target'
        ? { entity, name, template: { employeeId, metric, period, targetValue: Number(value) } }
        : {
            entity,
            name,
            template: { assigneeId: employeeId, title, description: description || undefined, dueInDays: Number(dueIn) },
            frequency,
            weekday: frequency === 'weekly' ? Number(weekday) : undefined,
            monthDay: frequency === 'monthly' ? Number(monthDay) : undefined,
          };
    try {
      await createRule(input);
      onCreated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create the rule');
    } finally {
      setBusy(false);
    }
  }

  const ready = name.trim() && employeeId && (entity === 'target' ? Number(value) >= 1 : title.trim());
  return (
    <Dialog
      isOpen
      onClose={busy ? () => undefined : onClose}
      title="New automatic rule"
      maxWidth="md"
      footer={
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button onClick={() => void save()} isLoading={busy} disabled={busy || !ready}>
            Create rule
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <Select
          label="What should be created?"
          value={entity}
          onChange={(e) => setEntity(e.target.value as typeof entity)}
          options={[
            { value: 'target', label: 'A target, every period' },
            { value: 'work_item', label: 'A work item, on a schedule' },
          ]}
        />
        <Input label="Rule name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Maya monthly calls target" />
        <Select label="For employee" value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} placeholder="Choose an employee" options={employees} />
        {entity === 'target' ? (
          <>
            <Select label="Measure" value={metric} onChange={(e) => setMetric(e.target.value)} options={TARGET_METRIC_OPTIONS.map((o) => ({ value: o.value, label: o.label }))} />
            <div className="grid grid-cols-2 gap-3">
              <Select
                label="Every"
                value={period}
                onChange={(e) => setPeriod(e.target.value as typeof period)}
                options={[
                  { value: 'daily', label: 'Day' },
                  { value: 'weekly', label: 'Week (from Monday)' },
                  { value: 'monthly', label: 'Month (from the 1st)' },
                  { value: 'quarterly', label: 'Quarter' },
                ]}
              />
              <Input label="Target value" type="number" min={1} value={value} onChange={(e) => setValue(e.target.value)} />
            </div>
          </>
        ) : (
          <>
            <Input label="Title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Send the weekly report" />
            <Textarea label="Description (optional)" value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
            <div className="grid grid-cols-2 gap-3">
              <Select
                label="Repeat"
                value={frequency}
                onChange={(e) => setFrequency(e.target.value as typeof frequency)}
                options={[
                  { value: 'daily', label: 'Every day' },
                  { value: 'weekly', label: 'Every week' },
                  { value: 'monthly', label: 'Every month' },
                ]}
              />
              {frequency === 'weekly' && (
                <Select label="On" value={weekday} onChange={(e) => setWeekday(e.target.value)} options={WEEKDAYS.map((d, i) => ({ value: String(i + 1), label: d }))} />
              )}
              {frequency === 'monthly' && <Input label="Day of month (1–28)" type="number" min={1} max={28} value={monthDay} onChange={(e) => setMonthDay(e.target.value)} />}
            </div>
            <Input label="Due after (days)" type="number" min={0} max={365} value={dueIn} onChange={(e) => setDueIn(e.target.value)} />
          </>
        )}
        {error && <Alert tone="danger" title="That didn't work" body={error} />}
      </div>
    </Dialog>
  );
}
