-- My Planner: fresh Supabase setup
-- Run once in Supabase Dashboard -> SQL Editor -> New query.
-- This preserves the app's existing JSON data model and isolates each user's row.

create table if not exists public.planner_data (
  user_id uuid primary key references auth.users (id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.planner_data enable row level security;

revoke all on table public.planner_data from anon;
grant select, insert, update, delete on table public.planner_data to authenticated;

drop policy if exists "Users can read their own planner data" on public.planner_data;
create policy "Users can read their own planner data"
  on public.planner_data
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert their own planner data" on public.planner_data;
create policy "Users can insert their own planner data"
  on public.planner_data
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their own planner data" on public.planner_data;
create policy "Users can update their own planner data"
  on public.planner_data
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete their own planner data" on public.planner_data;
create policy "Users can delete their own planner data"
  on public.planner_data
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);

-- Enable Supabase Realtime for cross-device change notifications.
do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'planner_data'
  ) then
    alter publication supabase_realtime add table public.planner_data;
  end if;
end
$$;
