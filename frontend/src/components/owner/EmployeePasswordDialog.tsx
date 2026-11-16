'use client';

import React, { useState } from 'react';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Input } from '@/components/ui/Input';
import { ApiError } from '@/lib/api/client';
import { rateLimitMessage } from '@/lib/api/rateLimit';
import type { EmployeeRow } from '@/lib/api/employees';
import { revealEmployeePassword, setTemporaryEmployeePassword } from '@/lib/api/identity';
import { useCompanyTime } from '@/lib/hooks/useCompanyTime';

export type PasswordDialogMode = 'reveal' | 'temporary';

function actionError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'REAUTH_FAILED') return 'Your password or verification code is incorrect.';
    if (err.code === 'TOO_MANY_ATTEMPTS' || err.code === 'RATE_LIMITED') return rateLimitMessage(err.retryAfterSeconds);
    if (err.code === 'STATE_CONFLICT') return 'Passwords of Owners and deactivated accounts cannot be viewed or set.';
    if (err.status === 403) return 'You are not allowed to do this.';
    return err.message;
  }
  return 'Something went wrong. Try again.';
}

type Result = { password: string | null; setAt: string | null; unreadable: boolean };

/**
 * Owner decision 2026-11-16: the Owner views a non-Owner employee's current password, or sets a new temporary
 * one. Each time: the Owner's own password and a current authenticator code. Every use is audited.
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
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [copied, setCopied] = useState(false);

  const close = () => {
    if (mode === 'temporary' && result?.password) onSaved(`New password set for ${employee.fullName}; their sessions ended`);
    setPassword('');
    setCode('');
    setError(null);
    setResult(null);
    setCopied(false);
    onClose();
  };

  const canSubmit = password.length > 0 && /^\d{6}$/.test(code) && !busy;
  const temporary = mode === 'temporary';

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit || !mode) return;
    setBusy(true);
    setError(null);
    const input = { employeeId: employee.id, currentPassword: password, token: code };
    try {
      if (temporary) {
        const r = await setTemporaryEmployeePassword(input);
        // onSaved runs on close: refreshing the list while the password is on screen could remount the drawer.
        setResult({ password: r.password, setAt: null, unreadable: false });
      } else {
        setResult(await revealEmployeePassword(input));
      }
    } catch (err) {
      setError(actionError(err));
    } finally {
      setPassword('');
      setCode('');
      setBusy(false);
    }
  }

  async function copy() {
    if (!result?.password) return;
    try {
      await navigator.clipboard.writeText(result.password);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  const formId = 'employee-password-form';
  return (
    <Dialog
      isOpen={mode !== null}
      onClose={busy ? () => undefined : close}
      title={temporary ? 'Set temporary password' : 'Show password'}
      description={
        result
          ? undefined
          : temporary
            ? `${employee.fullName} gets a new random password and is signed out everywhere. Earlier reset links stop working. Confirm with your own password and a current authenticator code.`
            : `Confirm with your own password and a current authenticator code. This view is recorded in the audit log.`
      }
      maxWidth="md"
      footer={
        result ? (
          <div className="flex justify-end">
            <Button onClick={close}>Done</Button>
          </div>
        ) : (
          <div className="flex justify-end gap-3">
            <Button type="button" variant="secondary" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" form={formId} isLoading={busy} disabled={!canSubmit} variant={temporary ? 'destructive' : 'primary'}>
              {temporary ? 'Set new password' : 'Show password'}
            </Button>
          </div>
        )
      }
    >
      {result ? (
        result.password ? (
          <div className="space-y-3">
            <div className="flex items-end gap-2">
              <Input
                label={`Password of ${employee.fullName}`}
                readOnly
                value={result.password}
                className="font-mono"
                onFocus={(e) => e.currentTarget.select()}
              />
              <Button type="button" variant="secondary" onClick={() => void copy()}>
                {copied ? 'Copied' : 'Copy'}
              </Button>
            </div>
            <p className="text-xs text-text-muted">
              {temporary
                ? 'Give it to the employee privately. They can keep it or change it in Profile.'
                : result.setAt
                  ? `Set ${time.format(result.setAt)}.`
                  : null}
            </p>
          </div>
        ) : (
          <Alert
            tone="warning"
            title="No viewable password yet"
            body={
              result.unreadable
                ? 'The stored copy can no longer be decrypted (the encryption key changed). Set a temporary password to replace it.'
                : 'This password was set before passwords became viewable. It becomes viewable the next time it is set: use Set temporary password, or send a reset link.'
            }
          />
        )
      ) : (
        <form id={formId} onSubmit={submit} className="space-y-3">
          <Input label="Your password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          <Input
            label="Your verification code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            required
          />
          {error && <Alert tone="danger" title={temporary ? 'Could not set the password' : 'Could not show the password'} body={error} role="alert" />}
        </form>
      )}
    </Dialog>
  );
}
