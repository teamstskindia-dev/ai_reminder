-- Admin two-factor sign-in (TOTP, authenticator apps). An admin can read every user's data, so a leaked password
-- alone must not be enough to sign in.
--  * totp_secret_enc: the authenticator secret, AES-256-GCM encrypted with ENCRYPTION_KEY (set during setup).
--  * totp_enabled_at: when two-factor sign-in was turned on; null = off (a pending setup secret stays unused).
alter table public.admins
  add column totp_secret_enc text,
  add column totp_enabled_at timestamptz,
  add constraint admins_totp_enabled_has_secret check (totp_enabled_at is null or totp_secret_enc is not null);
