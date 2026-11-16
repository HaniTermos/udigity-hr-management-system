-- Owner decision 2026-11-16: the Owner can view the current password of non-Owner employees.
-- Next to the bcrypt hash (still the only thing sign-in checks), every password set from now on for a
-- non-Owner employee is also kept AES-256-GCM encrypted (identity/passwordView.ts; TOTP_ENC_KEY keyring,
-- employee id bound as additional data). Owners' rows stay NULL. Passwords set before this migration are
-- not recoverable (only the hash exists) until the password is set again.
--   view_ciphertext  `v1.<iv>.<tag>.<ct>` (secretBox.ts format)
--   view_key_id      key id used, for rotation
--   view_set_at      when the stored copy was written
-- Additive only. Table-level grants cover the new columns.
ALTER TABLE credentials ADD COLUMN IF NOT EXISTS view_ciphertext TEXT;
ALTER TABLE credentials ADD COLUMN IF NOT EXISTS view_key_id VARCHAR(40);
ALTER TABLE credentials ADD COLUMN IF NOT EXISTS view_set_at TIMESTAMPTZ;
