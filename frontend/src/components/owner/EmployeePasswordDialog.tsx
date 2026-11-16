'use client';

import React, { useEffect, useState } from 'react';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { StateView } from '@/components/ui/State';
import { ApiError } from '@/lib/api/client';
import { rateLimitMessage } from '@/lib/api/rateLimit';
import type { EmployeeRow } from '@/lib/api/employees';
import { revealEmployeePassword, setTemporaryEmployeePassword, type EmployeePasswordInput } from '@/lib/api/identity';
import { useCompanyTime } from '@/lib/hooks/useCompanyTime';

export type PasswordDialogMode = 'reveal' | 'temporary';

function actionError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'REAUTH_FAILED') return 'Your password or the 6-digit code is not right. Check both and try again.';
    if (err.code === 'TOO_MANY_ATTEMPTS' || err.code === 'RATE_LIMITED') return rateLimitMessage(err.retryAfterSeconds);
    if (err.code === 'STATE_CONFLICT') return 'Passwords of Owners and deactivated accounts cannot be viewed or changed here.';
    if (err.status === 403) return 'You are not allowed to do this.';
    return err.message;
  }
  return 'Something went wrong. Try again.';
}

const needsConfirmation = (err: unknown) => err instanceof ApiError && err.code === 'REAUTH_REQUIRED';

type Result = { password: string | null; setAt: string | null; unreadable: boolean; notSet?: boolean; isNew: boolean };

/**
 * Owner decision 2026-11-16: the Owner views a non-Owner employee's current password, or creates a new one to hand
 * over. The Owner confirms with their own password + authenticator code once; for the next 10 minutes the
 * server lets these actions through without asking again. Every view and change is audited.
 */
export function EmployeePasswordDialog({
  employee,
  mode,
  onClose,
  onSaved,
}: {
  employee: EmployeeRow;
  mode: PasswordDialogMode | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const time = useCompanyTime();
  const [action, setAction] = useState<PasswordDialogMode>(mode ?? 'reveal');
  const [askAuth, setAskAuth] = useState(false);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(mode === 'reveal');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [copied, setCopied] = useState(false);
  const [changed, setChanged] = useState(false);

  const first = employee.fullName.split(' ')[0] || employee.fullName;

  async function run(next: PasswordDialogMode, withAuth: boolean) {
    setBusy(true);
    setError(null);
    const input: EmployeePasswordInput = withAuth
      ? { employeeId: employee.id, currentPassword: password, token: code }
      : { employeeId: employee.id };
    try {
      if (next === 'temporary') {
        const r = await setTemporaryEmployeePassword(input);
        // onSaved runs on close: refreshing the list while the password is on screen could remount the drawer.
        setChanged(true);
        setResult({ password: r.password, setAt: null, unreadable: false, isNew: true });
      } else {
        setResult({ ...(await revealEmployeePassword(input)), isNew: false });
      }
      setAskAuth(false);
    } catch (err) {
      if (needsConfirmation(err)) setAskAuth(true);
      else setError(actionError(err));
    } finally {
      setPassword('');
      setCode('');
      setBusy(false);
    }
  }

  // Opening "Show password" shows it at once when the Owner confirmed in the last 10 minutes. The drawer mounts
  // a fresh dialog per opening (key), so the state above always starts clean.
  useEffect(() => {
    if (mode !== 'reveal') return;
    let live = true;
    revealEmployeePassword({ employeeId: employee.id }).then(
      (r) => {
        if (!live) return;
        setResult({ ...r, isNew: false });
        setBusy(false);
      },
      (err: unknown) => {
        if (!live) return;
        if (needsConfirmation(err)) setAskAuth(true);
        else setError(actionError(err));
        setBusy(false);
      }
    );
    return () => {
      live = false;
    };
  }, [mode, employee.id]);

  const close = () => {
    if (changed) onSaved(`New password created for ${employee.fullName}; they were signed out`);
    onClose();
  };

  async function copy() {
    if (!result?.password) return;
    try {
      await navigator.clipboard.writeText(result.password);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  const authReady = password.length > 0 && /^\d{6}$/.test(code);
  const temporary = action === 'temporary';
  const formId = 'employee-password-form';

  const title = result?.password ? `${first}'s password` : temporary ? `New password for ${first}` : `${first}'s password`;

  let body: React.ReactNode;
  let footer: React.ReactNode;

  if (result?.password) {
    body = (
      <div className="space-y-3">
        <div className="flex items-end gap-2">
          <Input label="Password" readOnly value={result.password} className="font-mono text-base" onFocus={(e) => e.currentTarget.select()} />
          <Button type="button" variant="secondary" onClick={() => void copy()}>
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>
        <p className="text-[13px] text-text-secondary">
          {result.isNew
            ? `Give this to ${first} in person or by phone. ${first} signs in with it and can change it later in Profile.`
            : result.setAt
              ? `Last set ${time.format(result.setAt)}.`
              : null}
        </p>
      </div>
    );
    footer = (
      <div className="flex justify-end">
        <Button onClick={close}>Done</Button>
      </div>
    );
  } else if (result && !result.password) {
    body = result.notSet ? (
      <Alert
        tone="info"
        title={`${first} has not chosen a password yet`}
        body={`${first} was emailed an invitation link to choose one. If the email didn't arrive, create a password now and give it to ${first} yourself.`}
      />
    ) : (
      <Alert
        tone="info"
        title="This password can't be shown"
        body={`${
          result.unreadable
            ? 'The saved copy can no longer be opened.'
            : 'It was set before password viewing was turned on, so only a scrambled copy exists.'
        } Create a new password and it is shown right away. ${first} will be signed out and must use the new one.`}
      />
    );
    footer = (
      <div className="flex justify-end gap-3">
        <Button key="close" type="button" variant="secondary" onClick={close} disabled={busy}>
          Close
        </Button>
        {/* key: never reuse this DOM button as the form's submit button (one click would act twice). */}
        <Button
          key="create-now"
          type="button"
          isLoading={busy}
          disabled={busy}
          onClick={(e) => {
            e.preventDefault();
            setAction('temporary');
            void run('temporary', false);
          }}
        >
          Create new password
        </Button>
      </div>
    );
  } else if (busy && !askAuth && action === 'reveal') {
    body = <StateView type="loading" size="inline" title="Loading…" />;
    footer = null;
  } else {
    body = (
      <form
        id={formId}
        onSubmit={(e) => {
          e.preventDefault();
          if (askAuth && !authReady) return;
          void run(action, askAuth);
        }}
        className="space-y-3"
      >
        {temporary && (
          <p className="text-[13px] text-text-secondary">
            The system makes a new random password for {first}. {first} will be signed out and must use the new password. Old reset links stop
            working.
          </p>
        )}
        {askAuth && (
          <>
            <p className="text-[13px] text-text-secondary">
              To keep passwords safe, confirm it&apos;s you. You won&apos;t be asked again for the next 10 minutes.
            </p>
            <Input label="Your password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            <Input
              label="6-digit code from your authenticator app"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              required
            />
          </>
        )}
        {error && <Alert tone="danger" title="That didn't work" body={error} role="alert" />}
      </form>
    );
    footer = (
      <div className="flex justify-end gap-3">
        <Button type="button" variant="secondary" onClick={close} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" form={formId} isLoading={busy} disabled={busy || (askAuth && !authReady)} variant={temporary ? 'destructive' : 'primary'}>
          {temporary ? 'Create new password' : askAuth ? 'Confirm and show' : 'Show password'}
        </Button>
      </div>
    );
  }

  return (
    <Dialog isOpen={mode !== null} onClose={busy ? () => undefined : close} title={title} maxWidth="md" footer={footer}>
      {body}
    </Dialog>
  );
}
