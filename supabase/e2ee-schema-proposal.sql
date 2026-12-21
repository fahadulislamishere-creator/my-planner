-- PROPOSAL ONLY — do not apply to production until disposable-project tests pass.
-- Matches e2ee-supabase-repository.js. Requires authenticated JWT + per-user RLS.
create table if not exists public.planner_e2ee_keys (
  user_id uuid primary key references auth.users(id) on delete cascade,
  password_envelope jsonb not null,
  recovery_envelope jsonb not null,
  pending_recovery_key_envelope jsonb,
  setup_status text not null check (setup_status in ('pending', 'confirmed')),
  envelope_version integer not null default 1 check (envelope_version = 1),
  updated_at timestamptz not null default now(),
  constraint planner_e2ee_keys_recovery_state_check check (
    (setup_status = 'pending' and pending_recovery_key_envelope is not null)
    or
    (setup_status = 'confirmed' and pending_recovery_key_envelope is null)
  )
);

alter table public.planner_e2ee_keys enable row level security;
revoke all on table public.planner_e2ee_keys from anon, authenticated;
grant select, insert, update on table public.planner_e2ee_keys to authenticated;

drop policy if exists planner_e2ee_keys_select_own on public.planner_e2ee_keys;
create policy planner_e2ee_keys_select_own
  on public.planner_e2ee_keys for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists planner_e2ee_keys_insert_own on public.planner_e2ee_keys;
create policy planner_e2ee_keys_insert_own
  on public.planner_e2ee_keys for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists planner_e2ee_keys_update_own on public.planner_e2ee_keys;
create policy planner_e2ee_keys_update_own
  on public.planner_e2ee_keys for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

comment on table public.planner_e2ee_keys is
  'Client-side E2EE key envelopes; values are ciphertext only. Access is restricted to the owning authenticated user.';
