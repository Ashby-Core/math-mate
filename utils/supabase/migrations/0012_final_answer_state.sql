-- Final Answer state for a Session: the value the Tutor has read back and is
-- waiting for the Student to confirm, as {"checkId", "value"}, and whether a
-- Final Answer has been judged.
alter table public.tutoring_sessions
  add column if not exists final_answer_read_back jsonb,
  add column if not exists final_answer_judged boolean not null default false;
