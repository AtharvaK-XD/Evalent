-- Personal questions (preferences, how the candidate thinks) join the question bank.
alter table public.questions drop constraint if exists questions_qtype_check;
alter table public.questions
    add constraint questions_qtype_check check (qtype in ('technical', 'behavioural', 'system_design', 'personal'));
