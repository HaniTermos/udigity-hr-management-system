/**
 * Viewable employee passwords (Owner decision 2026-11-16; migration 999_staff_password_view). Owner: BE1.
 *
 * Sign-in still checks only the bcrypt hash. In addition, every password set for a NON-Owner employee is
 * kept AES-256-GCM encrypted in `credentials.view_ciphertext` (TOTP_ENC_KEY keyring, AAD
 * `password-view:<employeeId>` so a ciphertext copied to another row, or swapped with a TOTP secret, does not
 * open). Owners' passwords are never stored this way. The Owner reads one through
 * POST /api/auth/employee-passwords/reveal (password + 2FA re-authentication, audited).
 *
 * Trade-off accepted by the Owner: anyone holding both the database and TOTP_ENC_KEY can read these
 * passwords. Keep TOTP_ENC_KEY out of backups and the repository.
 */
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import type { Queryable } from '../../db/pool.js';
import { config } from '../../config/index.js';
import { be1Env } from './env.js';
import { openSecret, sealSecret, SecretBoxError } from './secretBox.js';
import { endAllSessions } from './sessions.js';

const aad = (employeeId: string) => `password-view:${employeeId}`;

/** Only non-Owner accounts are viewable. */
export const isViewableRole = (role: string): boolean => role !== 'owner';

/** Writes (or, for an Owner, clears) the viewable copy. Call in the same transaction as the hash update. */
export async function storeViewablePassword(client: Queryable, employeeId: string, role: string, plaintext: string): Promise<void> {
  if (!isViewableRole(role)) {
    await clearViewablePassword(client, employeeId);
    return;
  }
  const sealed = sealSecret(plaintext, aad(employeeId), be1Env.totp.current);
  await client.query(
    `UPDATE credentials SET view_ciphertext = $2, view_key_id = $3, view_set_at = CURRENT_TIMESTAMP WHERE employee_id = $1`,
    [employeeId, sealed.ciphertext, sealed.keyId]
  );
}

/** The password became unknown (reactivation, role change to Owner): drop the viewable copy. */
export async function clearViewablePassword(client: Queryable, employeeId: string): Promise<void> {
  await client.query(
    'UPDATE credentials SET view_ciphertext = NULL, view_key_id = NULL, view_set_at = NULL WHERE employee_id = $1',
    [employeeId]
  );
}

/** `not_set` = no password at all yet (invitation not used); `none` = a password exists but has no viewable copy. */
export type ReadResult = { kind: 'ok'; password: string; setAt: Date } | { kind: 'none' } | { kind: 'not_set' } | { kind: 'unreadable' };

export async function readViewablePassword(client: Queryable, employeeId: string): Promise<ReadResult> {
  const { rows } = await client.query<{ view_ciphertext: string | null; view_key_id: string | null; view_set_at: Date | null }>(
    'SELECT view_ciphertext, view_key_id, view_set_at FROM credentials WHERE employee_id = $1',
    [employeeId]
  );
  const r = rows[0];
  if (!r) return { kind: 'not_set' };
  if (!r.view_ciphertext || !r.view_key_id || !r.view_set_at) return { kind: 'none' };
  try {
    const password = openSecret({ ciphertext: r.view_ciphertext, keyId: r.view_key_id }, aad(employeeId), be1Env.totp.keyring);
    return { kind: 'ok', password, setAt: new Date(r.view_set_at) };
  } catch (err) {
    if (err instanceof SecretBoxError) return { kind: 'unreadable' };
    throw err;
  }
}

/** No look-alike characters (0/o, 1/l/i), so it can be read out or copied by hand. */
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/** Four groups of five (e.g. `k7mpq-x3vtr-…`): ~99 bits of entropy, 23 characters, well under bcrypt's 72 bytes. */
export function temporaryPassword(): string {
  const groups: string[] = [];
  for (let g = 0; g < 4; g++) {
    let s = '';
    for (let i = 0; i < 5; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)];
    groups.push(s);
  }
  return groups.join('-');
}

/**
 * Sets a password chosen by an Owner or the operator (not by the employee): new hash, lockout cleared,
 * viewable copy written, open invitation / reset links voided (so an old link cannot overwrite it) and every
 * session ended. Caller audits.
 */
export async function applyAssignedPassword(
  client: Queryable,
  target: { id: string; role: string },
  password: string
): Promise<{ endedSessions: number; linksRevoked: number }> {
  const hash = await bcrypt.hash(password, config.password.bcryptRounds);
  await client.query(
    `INSERT INTO credentials (employee_id, password_hash) VALUES ($1, $2)
     ON CONFLICT (employee_id) DO UPDATE SET password_hash = EXCLUDED.password_hash, failed_count = 0,
       failed_window_started_at = NULL, locked_until = NULL, updated_at = CURRENT_TIMESTAMP`,
    [target.id, hash]
  );
  await storeViewablePassword(client, target.id, target.role, password);
  const superseded = await client.query(
    `UPDATE security_tokens SET superseded_at = CURRENT_TIMESTAMP
     WHERE employee_id = $1 AND purpose IN ('password_reset', 'credential_setup')
       AND used_at IS NULL AND superseded_at IS NULL`,
    [target.id]
  );
  const ended = await endAllSessions(client, target.id, 'password_reset');
  return { endedSessions: ended.length, linksRevoked: superseded.rowCount ?? 0 };
}
