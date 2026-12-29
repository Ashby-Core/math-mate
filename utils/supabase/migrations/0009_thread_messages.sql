-- The back-and-forth hanging off one Annotation.

create table if not exists public.thread_messages (
  id            uuid primary key default gen_random_uuid(),
  annotation_id uuid not null references public.annotations(id) on delete cascade,
  student_id    uuid not null references public.profiles(id) on delete cascade,
  author        text not null check (author in ('student','tutor')),
  -- 'text', 'tutor', or the id of the Quick Reply tapped. The Quick Reply set
  -- lives in the app, so it is not repeated as a check constraint here.
  kind          text not null,
  body          text not null,
  created_at    timestamptz not null default now()
);

create index if not exists idx_thread_messages_annotation
  on public.thread_messages (annotation_id);
create index if not exists idx_thread_messages_student
  on public.thread_messages (student_id);

alter table public.thread_messages enable row level security;

drop policy if exists "thread_messages_select_own" on public.thread_messages;
create policy "thread_messages_select_own" on public.thread_messages
  for select to authenticated using (student_id = auth.uid());

-- A Student may only write in a Thread on their own Annotation. There are no
-- update or delete policies: a Thread is append-only.
drop policy if exists "thread_messages_insert_own" on public.thread_messages;
create policy "thread_messages_insert_own" on public.thread_messages
  for insert to authenticated
  with check (
    student_id = auth.uid()
    and exists (
      select 1 from public.annotations a
      where a.id = annotation_id and a.student_id = auth.uid()
    )
  );
