-- The durable record of a Student's Work: an append-only event log stored one
-- row per client batch (ADR 0002). Events are referenced by their per-session
-- `seq`, never by batch row id, so batches can later be compacted.
--
-- `tutoring_sessions.status` (active/completed/abandoned, migration 0002) is
-- already the Canvas tutor's Session status, and every other column there has a
-- default, so that table is unchanged and the chat tutor keeps working.

-- Lets the exclusion constraint below compare a uuid with `=` in a GiST index.
create extension if not exists btree_gist;

create table if not exists public.work_event_batches (
  id          uuid primary key default gen_random_uuid(),
  session_id  uuid not null references public.tutoring_sessions(id) on delete cascade,
  student_id  uuid not null references public.profiles(id) on delete cascade,
  first_seq   integer not null check (first_seq >= 1),
  last_seq    integer not null check (last_seq >= first_seq),
  events      jsonb not null,
  created_at  timestamptz not null default now(),
  -- No `seq` is ever stored twice for a session, even under concurrent appends.
  constraint work_event_batches_no_overlap exclude using gist (
    session_id with =,
    int4range(first_seq, last_seq, '[]') with &&
  )
);

create index if not exists idx_work_event_batches_student
  on public.work_event_batches (student_id);

alter table public.work_event_batches enable row level security;

drop policy if exists "work_batches_select_own" on public.work_event_batches;
create policy "work_batches_select_own" on public.work_event_batches
  for select to authenticated using (student_id = auth.uid());

-- A Student may only append to their own session. There are deliberately no
-- update or delete policies: the log is append-only.
drop policy if exists "work_batches_insert_own" on public.work_event_batches;
create policy "work_batches_insert_own" on public.work_event_batches
  for insert to authenticated
  with check (
    student_id = auth.uid()
    and exists (
      select 1 from public.tutoring_sessions s
      where s.id = session_id and s.student_id = auth.uid()
    )
  );
