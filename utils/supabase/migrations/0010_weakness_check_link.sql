-- Links a Weakness to the Check that most recently produced its Misconception,
-- so the evidence can be seen and challenged. Null for Weaknesses that no Check
-- produced.
alter table public.student_topic_weaknesses
  add column if not exists check_id uuid references public.checks(id) on delete set null;

create index if not exists idx_weaknesses_check
  on public.student_topic_weaknesses (check_id);

-- The increment has to move the link in the same statement. Dropped first: a
-- new parameter would otherwise add an ambiguous overload.
drop function if exists public.increment_weakness(uuid);

create or replace function public.increment_weakness(
  p_weakness_id uuid,
  p_check_id uuid default null
)
returns setof public.student_topic_weaknesses
language sql
set search_path = ''
as $$
  update public.student_topic_weaknesses
  set observed_count = observed_count + 1,
      last_observed = now(),
      check_id = coalesce(p_check_id, check_id)
  where id = p_weakness_id
  returning *;
$$;
