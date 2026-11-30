-- Email triage retry: when the AI could not check an email (service down, error, skipped), the email used
-- to be saved as "fyi" for good, so an urgent email never alerted. It is now kept as "not checked yet" and
-- checked again on the next syncs.
--  * triage_status: checked (by the AI, or for good by the rules), unchecked (retry; may alert once
--    checked), unchecked_quiet (retry; read during the first sync, which never alerts), gave_up (still not
--    checked after the retry limit; the rules' guess stays).
--  * triage_attempts: how many times the AI was asked about it.
-- Existing rows were all decided already, so they default to checked.
alter table public.email_messages
  add column triage_status   text not null default 'checked'
    check (triage_status in ('checked', 'unchecked', 'unchecked_quiet', 'gave_up')),
  add column triage_attempts integer not null default 0 check (triage_attempts >= 0);

-- The retry pass only looks at the few unchecked rows of one account.
create index email_messages_unchecked_idx on public.email_messages (account_id, received_at)
  where triage_status in ('unchecked', 'unchecked_quiet');
