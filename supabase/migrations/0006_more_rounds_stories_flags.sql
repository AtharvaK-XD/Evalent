-- More rounds (case study, take-home review, reverse interview, salary negotiation, group
-- discussion), the candidate's bank of prepared stories, and scores they marked as unfair.
-- As before, writes go through the backend; people can read only their own rows.

alter table public.interviews drop constraint if exists interviews_type_check;
alter table public.interviews
    add constraint interviews_type_check
    check (type in ('technical', 'behavioural', 'mixed', 'system_design', 'coding',
                    'debugging', 'sql', 'project', 'hr', 'intro', 'loop',
                    'case', 'takehome', 'reverse', 'negotiation', 'group'));

alter table public.questions drop constraint if exists questions_qtype_check;
alter table public.questions
    add constraint questions_qtype_check
    check (qtype in ('technical', 'behavioural', 'system_design', 'personal', 'coding',
                     'debugging', 'sql', 'project', 'hr', 'intro', 'curveball',
                     'case', 'takehome', 'reverse', 'negotiation', 'group'));

-- Stories the candidate keeps ready for behavioural questions.
create table if not exists public.stories (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    title text not null check (char_length(title) between 1 and 120),
    text text not null check (char_length(text) between 1 and 4000),
    tags text[] not null default '{}',
    created_at timestamptz not null default now()
);
create index if not exists stories_user_idx on public.stories (user_id, created_at desc);

alter table public.stories enable row level security;
create policy stories_read_own on public.stories
    for select to authenticated using (user_id = auth.uid());

-- "This score was unfair": one per question, feeding the scoring accuracy test.
create table if not exists public.score_flags (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users (id) on delete cascade,
    interview_id uuid not null references public.interviews (id) on delete cascade,
    question_number int not null check (question_number > 0),
    score int not null check (score between 0 and 10),
    note text not null default '' check (char_length(note) <= 500),
    created_at timestamptz not null default now(),
    unique (interview_id, question_number)
);
create index if not exists score_flags_user_idx on public.score_flags (user_id);

alter table public.score_flags enable row level security;
create policy score_flags_read_own on public.score_flags
    for select to authenticated using (user_id = auth.uid());
