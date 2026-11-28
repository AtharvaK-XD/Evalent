-- Resumes, panel interviews, follow-up questions, delivery coaching and coding rounds.

-- The candidate's resume as plain text, and the other interviewers on a panel.
alter table public.interviews add column if not exists resume text;
alter table public.interviews add column if not exists panel text[] not null default '{}';

-- How each answer was spoken (pace, fillers, pauses; code in a coding round), and who said each line.
alter table public.messages add column if not exists delivery jsonb;
alter table public.messages add column if not exists speaker text;

-- Coding interviews and coding questions.
alter table public.interviews drop constraint if exists interviews_type_check;
alter table public.interviews
    add constraint interviews_type_check
    check (type in ('technical', 'behavioural', 'mixed', 'system_design', 'coding'));
alter table public.questions drop constraint if exists questions_qtype_check;
alter table public.questions
    add constraint questions_qtype_check
    check (qtype in ('technical', 'behavioural', 'system_design', 'personal', 'coding'));
