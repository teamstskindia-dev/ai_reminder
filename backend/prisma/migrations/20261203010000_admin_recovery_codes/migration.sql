-- Admin two-factor recovery codes: ten one-time codes shown once when two-factor sign-in is turned on, for signing
-- in after losing the phone. Only keyed SHA-256 hashes are stored; a code is removed from the array when used.
alter table public.admins
  add column totp_recovery_hashes text[] not null default '{}';
