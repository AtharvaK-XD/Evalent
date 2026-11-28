-- Evalent initial schema (all phases).
-- Writes go through the backend only. Row Level Security lets a signed-in user
-- read their own rows and nothing else; tables without a policy are backend only.

create extension if not exists vector;

create table public.profiles (
    id          uuid primary key references auth.users (id) on delete cascade,
    name        text,
    target_role text,
    is_admin    boolean not null default false,
    created_at  timestamptz not null default now()
);

create table public.resumes (
    id          uuid primary key default gen_random_uuid(),
    user_id     uuid not null references auth.users (id) on delete cascade,
    file_path   text not null,
    parsed_json jsonb,
    created_at  timestamptz not null default now()
);

create table public.resume_chunks (
    id        uuid primary key default gen_random_uuid(),
    resume_id uuid not null references public.resumes (id) on delete cascade,
    text      text not null,
    embedding vector(1024)
);

-- Holds rubric points, so it must never be readable from the browser.
create table public.questions (
    id            uuid primary key default gen_random_uuid(),
    slug          text not null unique,
    role          text not null,
    level         text not null default 'any',
    topic         text not null,
    qtype         text not null check (qtype in ('technical', 'behavioural', 'system_design')),
    difficulty    text not null check (difficulty in ('easy', 'medium', 'hard')),
    text          text not null,
    rubric_points jsonb not null,
    source        text not null default 'seed',
    embedding     vector(1024),
    created_at    timestamptz not null default now()
);

create table public.interviews (
    id              uuid primary key default gen_random_uuid(),
    user_id         uuid not null references auth.users (id) on delete cascade,
    role            text not null,
    level           text not null check (level in ('intern', 'junior', 'mid', 'senior')),
    type            text not null check (type in ('technical', 'behavioural', 'mixed', 'system_design')),
    duration        integer not null check (duration in (15, 30, 45)),
    resume_id       uuid references public.resumes (id) on delete set null,
    job_description text,
    status          text not null default 'created' check (status in ('created', 'in_progress', 'completed')),
    state           jsonb not null,
    gap_topics      jsonb,
    started_at      timestamptz,
    ended_at        timestamptz,
    created_at      timestamptz not null default now()
);

create table public.interview_questions (
    id              uuid primary key default gen_random_uuid(),
    interview_id    uuid not null references public.interviews (id) on delete cascade,
    question_id     uuid not null references public.questions (id),
    order_index     integer not null,
    follow_ups_used integer not null default 0,
    unique (interview_id, order_index)
);

create table public.messages (
    id                uuid primary key default gen_random_uuid(),
    seq               bigint generated always as identity,
    interview_id      uuid not null references public.interviews (id) on delete cascade,
    sender            text not null check (sender in ('interviewer', 'candidate')),
    content           text not null,
    answer_label      text,
    question_index    integer not null,
    directive         text,
    client_message_id text,
    created_at        timestamptz not null default now(),
    unique (interview_id, client_message_id)
);

create table public.reports (
    id             uuid primary key default gen_random_uuid(),
    interview_id   uuid not null unique references public.interviews (id) on delete cascade,
    overall_score  integer check (overall_score between 0 and 100),
    hire_signal    text,
    area_scores    jsonb,
    per_question   jsonb,
    strengths      jsonb,
    improvements   jsonb,
    study_topics   jsonb,
    consistency    jsonb,
    created_at     timestamptz not null default now()
);

create table public.llm_calls (
    id                          uuid primary key default gen_random_uuid(),
    interview_id                uuid references public.interviews (id) on delete set null,
    user_id                     uuid references auth.users (id) on delete set null,
    purpose                     text not null,
    model                       text not null,
    status                      text not null,
    input_tokens                integer not null default 0,
    output_tokens               integer not null default 0,
    cache_read_input_tokens     integer not null default 0,
    cache_creation_input_tokens integer not null default 0,
    latency_ms                  integer not null,
    ttft_ms                     integer,
    cost_usd                    numeric(12, 6),
    created_at                  timestamptz not null default now()
);

create table public.eval_runs (
    id             uuid primary key default gen_random_uuid(),
    prompt_version text not null,
    scorer_model   text not null,
    n              integer not null,
    mae            double precision not null,
    pearson        double precision,
    spearman       double precision,
    cost_usd       numeric(12, 6),
    created_at     timestamptz not null default now()
);

create index resumes_user_idx on public.resumes (user_id);
create index resume_chunks_resume_idx on public.resume_chunks (resume_id);
create index interviews_user_idx on public.interviews (user_id, created_at desc);
create index messages_interview_idx on public.messages (interview_id, seq);
create index llm_calls_created_idx on public.llm_calls (created_at desc);
create index questions_embedding_idx on public.questions using hnsw (embedding vector_cosine_ops);
create index resume_chunks_embedding_idx on public.resume_chunks using hnsw (embedding vector_cosine_ops);

alter table public.profiles            enable row level security;
alter table public.resumes             enable row level security;
alter table public.resume_chunks       enable row level security;
alter table public.questions           enable row level security;
alter table public.interviews          enable row level security;
alter table public.interview_questions enable row level security;
alter table public.messages            enable row level security;
alter table public.reports             enable row level security;
alter table public.llm_calls           enable row level security;
alter table public.eval_runs           enable row level security;

create policy profiles_read_own on public.profiles
    for select to authenticated using (id = auth.uid());

create policy resumes_read_own on public.resumes
    for select to authenticated using (user_id = auth.uid());

create policy resume_chunks_read_own on public.resume_chunks
    for select to authenticated using (
        exists (select 1 from public.resumes r where r.id = resume_id and r.user_id = auth.uid())
    );

create policy interviews_read_own on public.interviews
    for select to authenticated using (user_id = auth.uid());

create policy interview_questions_read_own on public.interview_questions
    for select to authenticated using (
        exists (select 1 from public.interviews i where i.id = interview_id and i.user_id = auth.uid())
    );

create policy messages_read_own on public.messages
    for select to authenticated using (
        exists (select 1 from public.interviews i where i.id = interview_id and i.user_id = auth.uid())
    );

create policy reports_read_own on public.reports
    for select to authenticated using (
        exists (select 1 from public.interviews i where i.id = interview_id and i.user_id = auth.uid())
    );

-- Create a profile row whenever someone signs up.
create function public.handle_new_user() returns trigger
    language plpgsql
    security definer
    set search_path = ''
as $$
begin
    insert into public.profiles (id, name)
    values (new.id, new.raw_user_meta_data ->> 'full_name')
    on conflict (id) do nothing;
    return new;
end;
$$;

create trigger on_auth_user_created
    after insert on auth.users
    for each row execute function public.handle_new_user();
