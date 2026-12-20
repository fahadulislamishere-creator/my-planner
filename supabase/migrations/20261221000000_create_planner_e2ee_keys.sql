-- My Planner E2EE key-envelope metadata.
-- Apply only to a disposable/staging Supabase project after reviewing this migration.
-- This migration intentionally does NOT touch planner_data rows or existing grants/default privileges.

create table if not exists public.planner_e2ee_keys (
  user_id uuid primary key references auth.users(id) on delete cascade,
  password_envelope jsonb not null,
  recovery_envelope jsonb,
  pending_recovery_key_envelope jsonb,
  setup_status text not null default 'pending'
    check (setup_status in ('pending', 'confirmed')),
  envelope_version smallint not null default 1
    check (envelope_version = 1),
  updated_at timestamptz not null default now(),
  constraint planner_e2ee_password_envelope_object
    check (jsonb_typeof(password_envelope) = 'object'),
  constraint planner_e2ee_recovery_envelope_object
    check (recovery_envelope is null or jsonb_typeof(recovery_envelope) = 'object'),
  constraint planner_e2ee_pending_envelope_object
    check (pending_recovery_key_envelope is null or jsonb_typeof(pending_recovery_key_envelope) = 'object'),
  constraint planner_e2ee_pending_state_consistent
    check (
      (setup_status = 'pending' and pending_recovery_key_envelope is not null)
      or
      (setup_status = 'confirmed' and pending_recovery_key_envelope is null)
    )
);

alter table public.planner_e2ee_keys enable row level security;
alter table public.planner_e2ee_keys force row level security;

drop policy if exists "Users can read their own E2EE key metadata" on public.planner_e2ee_keys;
create policy "Users can read their own E2EE key metadata"
  on public.planner_e2ee_keys
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can create their own E2EE key metadata" on public.planner_e2ee_keys;
create policy "Users can create their own E2EE key metadata"
  on public.planner_e2ee_keys
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update their own E2EE key metadata" on public.planner_e2ee_keys;
create policy "Users can update their own E2EE key metadata"
  on public.planner_e2ee_keys
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- No client-side DELETE policy: key-envelope deletion must not be a casual client operation.
revoke all on table public.planner_e2ee_keys from anon, authenticated;
grant select, insert, update on table public.planner_e2ee_keys to authenticated;

comment on table public.planner_e2ee_keys is
  'Client-encrypted E2EE key envelopes only; never store plaintext planner keys or passwords here.';
