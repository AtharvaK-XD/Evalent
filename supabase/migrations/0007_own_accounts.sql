-- Accounts move from Supabase Auth into the app's own tables: email + password, sessions and
-- password reset codes. Everything that pointed at auth.users now points at public.users.
-- Anyone who already had a Supabase account keeps their id and data; they set a password with
-- "Forgot your password?" (their old one stays with Supabase).
-- Backend only: Row Level Security is on with no policies, so the browser can read none of it.

create table public.users (
    id            uuid primary key default gen_random_uuid(),
    email         text not null unique check (email = lower(email)),
    password_hash text,
    failed_logins integer not null default 0,
    locked_until  timestamptz,
    created_at    timestamptz not null default now()
);

create table public.auth_sessions (
    token_hash text primary key,
    user_id    uuid not null references public.users (id) on delete cascade,
    expires_at timestamptz not null,
    created_at timestamptz not null default now()
);
create index auth_sessions_user on public.auth_sessions (user_id);

create table public.password_resets (
    user_id    uuid primary key references public.users (id) on delete cascade,
    code_hash  text not null,
    expires_at timestamptz not null,
    sent_at    timestamptz not null,
    attempts   integer not null default 0
);

alter table public.users           enable row level security;
alter table public.auth_sessions   enable row level security;
alter table public.password_resets enable row level security;

-- Keep existing Supabase accounts (if any) and re-point every foreign key.
do $$
declare
    fk record;
begin
    insert into public.users (id, email, created_at)
    select id, lower(email), coalesce(created_at, now()) from auth.users
    where email is not null
    on conflict do nothing;

    for fk in
        select c.conname, c.conrelid::regclass as tbl, a.attname as col, c.confdeltype
        from pg_constraint c
        join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
        where c.contype = 'f' and c.confrelid = 'auth.users'::regclass
    loop
        -- Rows for users who never made it across (no email) cannot keep their link.
        if fk.confdeltype = 'n' then
            execute format('update %s t set %I = null where t.%I is not null and not exists '
                           '(select 1 from public.users u where u.id = t.%I)', fk.tbl, fk.col, fk.col, fk.col);
        else
            execute format('delete from %s t where not exists '
                           '(select 1 from public.users u where u.id = t.%I)', fk.tbl, fk.col);
        end if;
        execute format('alter table %s drop constraint %I', fk.tbl, fk.conname);
        execute format('alter table %s add constraint %I foreign key (%I) references public.users (id) %s',
                       fk.tbl, fk.conname, fk.col,
                       case fk.confdeltype when 'n' then 'on delete set null' else 'on delete cascade' end);
    end loop;
end
$$;

-- Profiles are now made by the backend when an account is created.
drop trigger if exists on_auth_user_created on auth.users;
