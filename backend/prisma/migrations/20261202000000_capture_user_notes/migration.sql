-- Captures: "Your notes", the user's own free-text notes on a recording, shown after its reminders.
alter table public.meetings
  add column user_notes text check (user_notes is null or char_length(user_notes) <= 10000);
