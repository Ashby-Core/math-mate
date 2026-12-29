-- A Check is one request for the Tutor to look at the Work; an Annotation is the
-- note it pins to items of that Work. Both reference Work by event `seq` and item
-- ids, never batch row ids (ADR 0002).

-- Set when the Session's opening greeting is sent, so it is only sent once.
alter table public.tutoring_sessions
  add column if not exists greeted_at timestamptz;

create table if not exists public.checks (
  id                  uuid primary key default gen_random_uuid(),
  session_id          uuid not null references public.tutoring_sessions(id) on delete cascade,
  student_id          uuid not null references public.profiles(id) on delete cascade,
  seq                 integer not null check (seq >= 0),
  renderer_version    integer not null,
  intent              text not null check (intent in ('verify','stuck','final_answer')),
  judgment            jsonb not null,
  model               text not null,
  usage               jsonb not null,
  snapshot_path       text,
  snapshot_expires_at timestamptz,
  created_at          timestamptz not null default now()
);

create table if not exists public.annotations (
  id                uuid primary key default gen_random_uuid(),
  check_id          uuid not null references public.checks(id) on delete cascade,
  session_id        uuid not null references public.tutoring_sessions(id) on delete cascade,
  student_id        uuid not null references public.profiles(id) on delete cascade,
  anchored_item_ids integer[] not null,
  -- Null until the Tutor's note has finished streaming.
  note              text,
  resolved          boolean not null default false,
  created_at        timestamptz not null default now()
);

create index if not exists idx_checks_student on public.checks (student_id);
create index if not exists idx_checks_session on public.checks (session_id);
create index if not exists idx_annotations_student on public.annotations (student_id);
create index if not exists idx_annotations_session on public.annotations (session_id);

alter table public.checks enable row level security;
alter table public.annotations enable row level security;

drop policy if exists "checks_select_own" on public.checks;
create policy "checks_select_own" on public.checks
  for select to authenticated using (student_id = auth.uid());

drop policy if exists "checks_insert_own" on public.checks;
create policy "checks_insert_own" on public.checks
  for insert to authenticated
  with check (
    student_id = auth.uid()
    and exists (
      select 1 from public.tutoring_sessions s
      where s.id = session_id and s.student_id = auth.uid()
    )
  );

drop policy if exists "annotations_select_own" on public.annotations;
create policy "annotations_select_own" on public.annotations
  for select to authenticated using (student_id = auth.uid());

drop policy if exists "annotations_insert_own" on public.annotations;
create policy "annotations_insert_own" on public.annotations
  for insert to authenticated
  with check (
    student_id = auth.uid()
    and exists (
      select 1 from public.tutoring_sessions s
      where s.id = session_id and s.student_id = auth.uid()
    )
  );

drop policy if exists "annotations_update_own" on public.annotations;
create policy "annotations_update_own" on public.annotations
  for update to authenticated
  using (student_id = auth.uid()) with check (student_id = auth.uid());

-- Snapshot images, private, under {student_id}/{session_id}/{check_id}/.
insert into storage.buckets (id, name, public)
values ('check-snapshots', 'check-snapshots', false)
on conflict (id) do nothing;

drop policy if exists "check_snapshots_select_own" on storage.objects;
create policy "check_snapshots_select_own" on storage.objects
  for select to authenticated
  using (bucket_id = 'check-snapshots' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "check_snapshots_insert_own" on storage.objects;
create policy "check_snapshots_insert_own" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'check-snapshots' and (storage.foldername(name))[1] = auth.uid()::text);
