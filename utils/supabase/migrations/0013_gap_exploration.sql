-- The Gap being explored in a Thread, if any, and which Gaps have had their
-- first practice answer counted toward Mastery.
alter table public.tutoring_sessions
  add column if not exists gap_exploration jsonb not null
  default '{"exploring": null, "countedTopicIds": []}'::jsonb;
