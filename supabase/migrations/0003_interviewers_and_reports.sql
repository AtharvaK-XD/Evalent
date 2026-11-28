-- Each interview is run by one of five interviewers, who may remember an earlier interview.
alter table public.interviews
    add column interviewer text not null default 'daniel'
        check (interviewer in ('daniel', 'marcus', 'amara', 'sofia', 'arjun')),
    add column memory text;

-- The written feedback: hire_signal holds the verdict ('ready', 'close', 'not_yet').
alter table public.reports add column summary text;
