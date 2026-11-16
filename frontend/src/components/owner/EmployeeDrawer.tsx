'use client';

import React, { useState } from 'react';
import useSWR from 'swr';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Drawer } from '@/components/ui/Drawer';
import { Icon } from '@/components/ui/Icon';
import { Checkbox, Input, Select, Textarea } from '@/components/ui/Input';
import { StateView } from '@/components/ui/State';
import { ApiError, swrFetcher } from '@/lib/api/client';
import { rolesPaths, type RoleSummary } from '@/lib/api/roles';
import {
  createEmployee,
  employeesPaths,
  getOpenItems,
  deleteEmployee,
  setEmployeeActive,
  updateEmployee,
  type EmployeeRow,
  type OpenItemsDto,
} from '@/lib/api/employees';
import { requestPasswordReset } from '@/lib/api/identity';
import type { Role } from '@/lib/api/types';
import { AttendanceEmployeeSchedule } from './AttendanceEmployeeSchedule';
import { EmployeePasswordDialog, type PasswordDialogMode } from './EmployeePasswordDialog';
import { formatClock, formatRoles, ROLE_OPTIONS } from './format';

/** Role picker options: the server's role list by display name; the four built-in roles until it loads. */
function roleOptionsFrom(roles: RoleSummary[] | undefined): { value: Role; label: string }[] {
  return roles && roles.length > 0 ? roles.map((r) => ({ value: r.id as Role, label: r.name })) : ROLE_OPTIONS;
}

export interface EmployeeDrawerProps {
  /** `null` = closed. `'new'` = create. */
  target: EmployeeRow | 'new' | null;
  timeZone: string;
  onClose: () => void;
  /** Called after any successful write so the list can revalidate. */
  onSaved: (message: string) => void;
}

export function EmployeeDrawer({ target, timeZone, onClose, onSaved }: EmployeeDrawerProps) {
  const isNew = target === 'new';
  const employee = target && target !== 'new' ? target : null;
  return (
    <Drawer
      isOpen={target !== null}
      onClose={onClose}
      title={isNew ? 'Add employee' : 'Edit employee'}
      subtitle={isNew ? 'Create an account; a set-password link is queued by email' : employee ? `${employee.fullName} · ${formatRoles(employee.roles, employee.role)}` : undefined}
    >
      {target !== null && (
        <EmployeeForm
          key={employee ? `${employee.id}:${employee.version}` : 'new'}
          employee={employee}
          timeZone={timeZone}
          onClose={onClose}
          onSaved={onSaved}
        />
      )}
    </Drawer>
  );
}

type Fields = { fullName: string; jobTitle: string; email: string; phone: string; department: string; role: Role | '' };

function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'LAST_ACTIVE_OWNER') return 'This is the last active Owner. Make another employee an active Owner first.';
    if (err.code === 'CANNOT_DEACTIVATE_SELF') return 'You cannot change your own role or deactivate your own account.';
  }
  return err instanceof ApiError ? err.message : 'Something went wrong. Your data is safe — try again.';
}

function EmployeeForm({
  employee,
  timeZone,
  onClose,
  onSaved,
}: {
  employee: EmployeeRow | null;
  timeZone: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [f, setF] = useState<Fields>({
    fullName: employee?.fullName ?? '',
    jobTitle: employee?.jobTitle ?? '',
    email: employee?.email ?? '',
    phone: employee?.phone ?? '',
    department: employee?.department ?? '',
    // No default role on create: a silent default could hand a new account the wrong access.
    role: employee?.role ?? '',
  });
  const [roleMissing, setRoleMissing] = useState(false);
  // Multi-role: roles held next to the primary role (create form; existing employees use "Change roles…").
  const [extraRoles, setExtraRoles] = useState<Role[]>([]);
  const [busy, setBusy] = useState(false);
  const [resetSending, setResetSending] = useState(false);
  const [error, setError] = useState<ApiError | Error | null>(null);
  const [roleOpen, setRoleOpen] = useState(false);
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [passwordMode, setPasswordMode] = useState<PasswordDialogMode | null>(null);

  async function handleSendReset() {
    if (!employee) return;
    setResetSending(true);
    setError(null);
    try {
      await requestPasswordReset(employee.email);
      onSaved(`Password reset link sent to ${employee.email}`);
    } catch (err) {
      setError(err instanceof Error ? err : new Error('Failed to send reset link'));
    } finally {
      setResetSending(false);
    }
  }
  // Custom roles are on (Owner decision 2026-10-29): the four built-in roles plus the active custom roles, by name.
  const { data: rolesResp } = useSWR<{ roles: RoleSummary[] }>(rolesPaths.roles, swrFetcher);
  const roleOptions = roleOptionsFrom(rolesResp?.roles);
  const roleNames = Object.fromEntries(roleOptions.map((o) => [o.value, o.label]));
  const set = <K extends keyof Fields>(k: K, v: Fields[K]) => setF((cur) => ({ ...cur, [k]: v }));

  const fieldErrors = error instanceof ApiError ? error.fieldErrors : {};
  const fe = (k: string) => fieldErrors[k]?.[0];
  const conflict = error instanceof ApiError && error.isVersionConflict;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!employee && !f.role) {
      setRoleMissing(true);
      return;
    }
    setBusy(true);
    const profile = {
      fullName: f.fullName.trim(),
      email: f.email.trim(),
      jobTitle: f.jobTitle.trim() || null,
      phone: f.phone.trim() || null,
      department: f.department.trim() || null,
    };
    try {
      if (employee) {
        await updateEmployee(employee.id, { ...profile, version: employee.version });
        onSaved(`${profile.fullName} saved`);
      } else {
        await createEmployee({ ...profile, role: f.role as Role, additionalRoles: extraRoles.filter((r) => r !== f.role) });
        onSaved(`${profile.fullName} added`);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err : new Error('Save failed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
    <form id="employee-form" onSubmit={save} className="space-y-6" noValidate>
      {conflict && (
        <StateView
          type="save-conflict"
          size="inline"
          action={
            <Button type="button" variant="link" onClick={() => {
                onSaved('Reloaded latest employee data');
                onClose();
              }}>
              Review the latest version
            </Button>
          }
        />
      )}
      {error && !conflict && Object.keys(fieldErrors).length === 0 && <Alert tone="danger" title="Could not save" body={errorText(error)} />}

      <section className="space-y-4" aria-labelledby="emp-profile">
        <h3 id="emp-profile" className="ds-overline text-text-secondary">
          Profile details
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input label="Full name" required value={f.fullName} onChange={(e) => set('fullName', e.target.value)} placeholder="e.g. Maya Khoury" error={fe('fullName')} />
          <Input label="Job title" value={f.jobTitle} onChange={(e) => set('jobTitle', e.target.value)} placeholder="e.g. Call Center agent" error={fe('jobTitle')} />
        </div>
        <Input
          label="Email"
          required
          type="email"
          value={f.email}
          onChange={(e) => set('email', e.target.value)}
          placeholder="maya.khoury@udigity.example"
          error={fe('email') ?? (error instanceof ApiError && error.code === 'CONFLICT_DUPLICATE' ? 'This email is already in use.' : undefined)}
        />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Input label="Phone" type="tel" value={f.phone} onChange={(e) => set('phone', e.target.value)} placeholder="70 000 121" error={fe('phone')} />
          <Input label="Department" value={f.department} onChange={(e) => set('department', e.target.value)} placeholder="Calling" error={fe('department')} />
        </div>
        {!employee && (
          <Select
            label="Main role"
            required
            value={f.role}
            onChange={(e) => {
              set('role', e.target.value as Role);
              setRoleMissing(false);
            }}
            placeholder="Select the main role"
            options={roleOptions}
            error={fe('role') ?? (roleMissing ? 'Choose a role for this employee.' : undefined)}
            helperText="Changing roles later revokes the employee's sessions."
          />
        )}
        {!employee && f.role && f.role !== 'owner' && (
          <ExtraRolesChecklist
            options={roleOptions}
            primary={f.role as Role}
            value={extraRoles}
            onChange={setExtraRoles}
            error={fe('additionalRoles')}
          />
        )}
      </section>

      {employee && <AttendanceEmployeeSchedule employeeId={employee.id} />}

      {employee && (
        <section className="space-y-4 pt-4 border-t border-border-subtle" aria-labelledby="emp-role">
          <div>
            <h3 id="emp-role" className="ds-overline text-text-secondary">
              Role and status
            </h3>
            <p className="text-xs text-text-muted mt-1">Not edited in this form. Change roles revokes sessions; Deactivate lists open work first.</p>
          </div>
          <dl className="space-y-2 text-[13px]">
            <div className="flex justify-between gap-4">
              <dt className="text-text-secondary">{(employee.additionalRoles?.length ?? 0) > 0 ? 'Roles' : 'Role'}</dt>
              <dd className="font-medium text-text-primary text-right">{formatRoles(employee.roles, employee.role, roleNames)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-text-secondary">Account · sessions</dt>
              <dd className="font-medium text-text-primary text-right">
                <Badge tone={employee.isActive ? 'success' : 'neutral'} className="mr-2">
                  {employee.isActive ? 'Active' : 'Deactivated'}
                </Badge>
                {employee.sessions.activeCount > 0 && employee.sessions.activeSince
                  ? `${employee.sessions.activeCount} session since ${formatClock(employee.sessions.activeSince, timeZone)}`
                  : 'No active session'}
              </dd>
            </div>
          </dl>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="secondary" onClick={() => setRoleOpen(true)}>
              Change roles…
            </Button>
            {employee.isActive ? (
              <Button type="button" variant="destructive" onClick={() => setDeactivateOpen(true)}>
                Deactivate…
              </Button>
            ) : (
              <Button type="button" variant="secondary" onClick={() => setDeactivateOpen(true)}>
                Reactivate…
              </Button>
            )}
            <Button type="button" variant="link" className="text-status-danger-fg" onClick={() => setDeleteOpen(true)}>
              Delete account…
            </Button>
          </div>
          <p className="text-xs text-text-muted leading-relaxed">
            Send reset link queues an email; delivery failures appear in Delivery monitor.
          </p>
        </section>
      )}

      {employee && employee.role !== 'owner' && employee.isActive && (
        <section className="space-y-3 pt-4 border-t border-border-subtle" aria-labelledby="emp-password">
          <div>
            <h3 id="emp-password" className="ds-overline text-text-secondary">
              Password
            </h3>
            <p className="text-xs text-text-muted mt-1">
              See {employee.fullName.split(' ')[0]}&apos;s password, or create a new one to give them. Every use is recorded.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="secondary" onClick={() => setPasswordMode('reveal')} leadingIcon={<Icon name="lock" size={16} />}>
              Show password
            </Button>
            <Button type="button" variant="secondary" onClick={() => setPasswordMode('temporary')}>
              Create new password…
            </Button>
          </div>
        </section>
      )}

      <div className="flex items-center gap-3 pt-2 border-t border-border-subtle">
        {employee && (
          <Button
            type="button"
            variant="secondary"
            isLoading={resetSending}
            disabled={resetSending}
            onClick={handleSendReset}
            leadingIcon={<Icon name="mail" size={16} />}
          >
            Send reset link
          </Button>
        )}
        <span className="flex-1" />
        <Button type="button" variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" isLoading={busy} disabled={busy}>
          {employee ? 'Save changes' : 'Add employee'}
        </Button>
      </div>

    </form>
      {employee && (
        <>
          <ChangeRoleDialog
            employee={employee}
            isOpen={roleOpen}
            onClose={() => setRoleOpen(false)}
            onSaved={(m) => {
              setRoleOpen(false);
              onSaved(m);
              onClose();
            }}
          />
          {passwordMode && (
            <EmployeePasswordDialog key={passwordMode} employee={employee} mode={passwordMode} onClose={() => setPasswordMode(null)} onSaved={onSaved} />
          )}
          {deleteOpen && (
            <DeleteAccountDialog
              employee={employee}
              onClose={() => setDeleteOpen(false)}
              onDeleted={(m) => {
                setDeleteOpen(false);
                onSaved(m);
                onClose();
              }}
            />
          )}
          <StatusDialog
            employee={employee}
            isOpen={deactivateOpen}
            onClose={() => setDeactivateOpen(false)}
            onSaved={(m) => {
              setDeactivateOpen(false);
              onSaved(m);
              onClose();
            }}
          />
        </>
      )}
    </>
  );
}

function ChangeRoleDialog({
  employee,
  isOpen,
  onClose,
  onSaved,
}: {
  employee: EmployeeRow;
  isOpen: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [role, setRole] = useState<Role>(employee.role);
  const initialExtras = [...(employee.additionalRoles ?? [])].sort();
  const [extras, setExtras] = useState<Role[]>(initialExtras);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { data: rolesResp } = useSWR<{ roles: RoleSummary[] }>(isOpen ? rolesPaths.roles : null, swrFetcher);
  const roleOptions = roleOptionsFrom(rolesResp?.roles);
  const names = Object.fromEntries(roleOptions.map((o) => [o.value, o.label]));

  // An Owner holds no other role; the main role is never also an additional one.
  const nextExtras = role === 'owner' ? [] : extras.filter((r) => r !== role).sort();
  const unchanged = role === employee.role && nextExtras.join(',') === initialExtras.join(',');
  const nextLabel = formatRoles([role, ...nextExtras], undefined, names);

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await updateEmployee(employee.id, { role, additionalRoles: nextExtras, version: employee.version });
      onSaved(`${employee.fullName} is now ${nextLabel}; sessions revoked`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title="Change roles"
      description={`${employee.fullName} is currently ${formatRoles(employee.roles, employee.role, names)}. Every active session is revoked and the employee signs in again.`}
      maxWidth="sm"
      footer={
        <div className="flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" onClick={confirm} isLoading={busy} disabled={busy || unchanged}>
            Save roles
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Select label="Main role" value={role} onChange={(e) => setRole(e.target.value as Role)} options={roleOptions} />
        {role !== 'owner' && <ExtraRolesChecklist options={roleOptions} primary={role} value={extras} onChange={setExtras} />}
        {error !== null && <Alert tone="danger" title="Could not change roles" body={errorText(error)} />}
      </div>
    </Dialog>
  );
}

/**
 * Multi-role: roles the employee also holds next to the main role. Access is the union of all roles held.
 * The Owner role is never offered here (it cannot be combined), nor the main role itself.
 */
function ExtraRolesChecklist({
  options,
  primary,
  value,
  onChange,
  error,
}: {
  options: { value: Role; label: string }[];
  primary: Role;
  value: Role[];
  onChange: (next: Role[]) => void;
  error?: string;
}) {
  const choices = options.filter((o) => o.value !== 'owner' && o.value !== primary);
  if (choices.length === 0) return null;
  const toggle = (r: Role, on: boolean) => onChange(on ? [...new Set([...value, r])] : value.filter((x) => x !== r));
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium text-text-primary">Also works as (optional)</legend>
      <p className="text-xs text-text-muted">The employee gets everything each ticked role allows, on top of the main role.</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {choices.map((o) => (
          <Checkbox key={o.value} label={o.label} checked={value.includes(o.value)} onChange={(e) => toggle(o.value, e.target.checked)} />
        ))}
      </div>
      {error && <p className="text-[13px] text-status-danger-fg font-medium" role="alert">{error}</p>}
    </fieldset>
  );
}

const WORK_LABELS: { key: Exclude<keyof OpenItemsDto, 'unavailable'>; label: string }[] = [
  { key: 'assignments', label: 'Calling assignments' },
  { key: 'followUps', label: 'Open follow-ups' },
  { key: 'corrections', label: 'Corrections to resolve' },
  { key: 'deals', label: 'Open deals' },
  { key: 'projects', label: 'Projects' },
  { key: 'openTasks', label: 'Open tasks' },
  { key: 'openAttendanceSessions', label: 'Open attendance sessions' },
];

function StatusDialog({
  employee,
  isOpen,
  onClose,
  onSaved,
}: {
  employee: EmployeeRow;
  isOpen: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const deactivating = employee.isActive;
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { data: counts, error: loadError } = useSWR<OpenItemsDto>(
    isOpen && deactivating ? employeesPaths.openItems(employee.id) : null,
    () => getOpenItems(employee.id),
  );
  // null = module not shipped yet: shown as "Not available yet", never as 0 (BE1-C1).
  const rows = counts ? WORK_LABELS.filter((w) => counts[w.key] === null || (counts[w.key] ?? 0) > 0) : [];
  const hasUnavailable = counts ? WORK_LABELS.some((w) => counts[w.key] === null) : false;

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await setEmployeeActive(employee.id, {
        isActive: !deactivating,
        version: employee.version,
        reason: reason.trim() || undefined,
      });
      onSaved(deactivating ? `${employee.fullName} deactivated; sessions revoked` : `${employee.fullName} reactivated`);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={deactivating ? 'Deactivate account' : 'Reactivate account'}
      description={
        deactivating
          ? `${employee.fullName} is signed out everywhere at once. Open work stays attached and is flagged "assignee inactive" until you reassign it.`
          : `${employee.fullName} can sign in again with their existing credentials.`
      }
      maxWidth="md"
      footer={
        <div className="flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" variant={deactivating ? 'destructive' : 'primary'} onClick={confirm} isLoading={busy} disabled={busy}>
            {deactivating ? 'Deactivate' : 'Reactivate'}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        {deactivating && (
          <div>
            <h3 className="ds-overline text-text-secondary mb-2">Open work that stays with this employee</h3>
            {loadError ? (
              <StateView type="error" size="inline" body="Open work could not be loaded. You can still continue." />
            ) : !counts ? (
              <StateView type="loading" size="inline" title="Loading open work…" />
            ) : rows.length === 0 ? (
              <p className="text-[13px] text-text-secondary">No open work.</p>
            ) : (
              <>
              <ul className="divide-y divide-border-subtle rounded-lg border border-border-default">
                {rows.map((r) => (
                  <li key={r.key} className="flex justify-between px-3 py-2 text-[13px]">
                    <span className="text-text-secondary">{r.label}</span>
                    {counts[r.key] === null ? (
                      <span className="text-text-muted">Not available yet</span>
                    ) : (
                      <span className="font-semibold tabular-nums text-text-primary">{counts[r.key]}</span>
                    )}
                  </li>
                ))}
              </ul>
              {hasUnavailable && (
                <p className="mt-2 text-xs text-text-muted">
                  Some modules do not report open work yet, so those counts are not shown. They are not zero.
                </p>
              )}
              </>
            )}
          </div>
        )}
        <Textarea label="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} rows={2} />
        {error !== null && <Alert tone="danger" title="Could not update the account" body={errorText(error)} />}
      </div>
    </Dialog>
  );
}

/**
 * Owner decision 2026-11-16: delete an employee account. The server decides: no work history → removed completely;
 * history → personal data erased and shown as "Deleted employee" in old records. The Owner retypes the full name.
 */
function DeleteAccountDialog({
  employee,
  onClose,
  onDeleted,
}: {
  employee: EmployeeRow;
  onClose: () => void;
  onDeleted: (message: string) => void;
}) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  const matches = norm(typed) === norm(employee.fullName);

  async function confirm() {
    if (!matches) return;
    setBusy(true);
    setError(null);
    try {
      const r = await deleteEmployee(employee.id, { version: employee.version, confirmName: typed });
      onDeleted(
        r.mode === 'removed'
          ? `${employee.fullName}'s account was deleted`
          : `${employee.fullName}'s account was deleted; past work stays as "Deleted employee"`,
      );
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      isOpen
      onClose={busy ? () => undefined : onClose}
      title="Delete account"
      description={`This cannot be undone. ${employee.fullName} is signed out and can never sign in again.`}
      maxWidth="md"
      footer={
        <div className="flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="button" variant="destructive" onClick={() => void confirm()} isLoading={busy} disabled={busy || !matches}>
            Delete permanently
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <ul className="list-disc pl-5 space-y-1 text-[13px] text-text-secondary">
          <li>If {employee.fullName} has no work in the system yet, the account is removed completely.</li>
          <li>
            If they have past work (calls, deals, attendance, tasks…), that work is kept, and their name, email, phone and password are
            erased. Old records will show &quot;Deleted employee&quot;.
          </li>
          <li>Their email address becomes free to use for a new account.</li>
          <li>To only stop access for now, use Deactivate instead.</li>
        </ul>
        <Input
          label={`Type ${employee.fullName} to confirm`}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoComplete="off"
          placeholder={employee.fullName}
        />
        {error !== null && <Alert tone="danger" title="Could not delete the account" body={errorText(error)} />}
      </div>
    </Dialog>
  );
}
