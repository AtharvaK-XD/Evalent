-- New rounds (debugging, SQL, project deep dive, HR, intro drill, hiring loop), interview options,
-- questions the candidate writes, and code shown in the editor.

-- Style and project notes for an interview.
alter table public.interviews add column if not exists options jsonb not null default '{}';

-- Broken code or a SQL schema shown in the editor, and who wrote a question (null for the bank).
alter table public.questions add column if not exists code text;
alter table public.questions add column if not exists owner_id uuid references auth.users (id) on delete cascade;
create index if not exists questions_owner_idx on public.questions (owner_id) where owner_id is not null;

-- Deleting an interview also deletes which questions it used.
alter table public.interview_questions drop constraint if exists interview_questions_question_id_fkey;
alter table public.interview_questions
    add constraint interview_questions_question_id_fkey
    foreign key (question_id) references public.questions (id) on delete cascade;

alter table public.interviews drop constraint if exists interviews_type_check;
alter table public.interviews
    add constraint interviews_type_check
    check (type in ('technical', 'behavioural', 'mixed', 'system_design', 'coding',
                    'debugging', 'sql', 'project', 'hr', 'intro', 'loop'));

alter table public.questions drop constraint if exists questions_qtype_check;
alter table public.questions
    add constraint questions_qtype_check
    check (qtype in ('technical', 'behavioural', 'system_design', 'personal', 'coding',
                     'debugging', 'sql', 'project', 'hr', 'intro', 'curveball'));
