# E2EE key-storage schema proposal

Status: design proposal only. This file does not apply SQL or change any Supabase project.

## Goals

- Keep password-wrapped and recovery-wrapped DEK envelopes separate from `planner_data.data`.
- Never put plaintext planner state or raw keys in this table.
- Preserve compatibility with existing clients that expect `planner_data.data.tasks`.
- Permit each authenticated account to read and update only its own envelope row.
- Do not provide a normal client-side DELETE policy: deleting the only envelopes can make ciphertext permanently unrecoverable.

## Proposed table

The following SQL is a reviewable proposal, not an executed migration:

```sql
create table if not exists public.planner_key_envelopes (
  user_id uuid primary key references auth.users(id) on delete cascade,
  password_envelope jsonb not null,
  recovery_envelope jsonb not null,
  setup_status text not null default 'pending'
    check (setup_status in ('pending', 'confirmed')),
  pending_recovery_key_envelope jsonb,
  format_version smallint not null default 1
    check (format_version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (setup_status = 'pending' and pending_recovery_key_envelope is not null)
    or
    (setup_status = 'confirmed' and pending_recovery_key_envelope is null)
  )
);

alter table public.planner_key_envelopes enable row level security;

revoke all on table public.planner_key_envelopes from anon;
revoke all on table public.planner_key_envelopes from authenticated;
grant select, insert, update on table public.planner_key_envelopes to authenticated;

create policy "Users can read their own key envelopes"
  on public.planner_key_envelopes
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can create their own key envelopes"
  on public.planner_key_envelopes
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users can update their own key envelopes"
  on public.planner_key_envelopes
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
```

## Important implementation notes

1. Do not expose a DELETE policy to the normal client. Account deletion can still cascade through the foreign key as part of the account lifecycle.
2. The app must validate envelope format, version, KDF bounds, salt, nonce, and ciphertext before use. JSONB is storage, not validation.
3. Do not add a trigger or client-managed timestamp assumption until the app's update contract is defined. If a trigger is later used, review its privileges and security context.
4. Check Supabase Data API exposure and explicit grants in the target project before relying on REST access. RLS and table grants solve different problems.
5. Keep this table independent of `planner_data`; old clients must never be able to replace or partially overwrite encrypted key metadata by writing the planner payload.
6. A missing or invalid envelope must lock the account and stop cloud writes. It must never trigger automatic key regeneration over existing ciphertext.
7. Password changes should update only `password_envelope` plus the temporary pending-recovery envelope when setup is pending; recovery-key rotation should update `recovery_envelope` only after the new code has been confirmed and tested.
9. `pending_recovery_key_envelope` is a temporary, password-protected envelope for resuming an interrupted first-time setup. It must be cleared atomically when `setup_status` becomes `confirmed`. It is not a normal recovery envelope.
8. Do not persist raw recovery-key material or the printable recovery code in Supabase, localStorage, logs, analytics, or crash reports.

## Safe rollout gate

Before any production migration:

- Confirm recovery-key display, copy/download, confirmation, and restore UX.
- Back up the existing plaintext cloud row and local data without overwriting either.
- Implement a versioned compatibility gate so old clients cannot write plaintext after encryption is enabled.
- Test create, unlock, device restore, password change, recovery, sign-out, account switching, offline edits, merge, realtime updates, and backup/restore on a controlled test account.
- Verify RLS using two separate authenticated test accounts and an unauthenticated client.
- Verify encrypted read-back before considering any old plaintext copy for later removal.
- Test pending-to-confirmed transitions and ensure the temporary recovery-key envelope is atomically cleared.
- Obtain separate explicit approval before applying schema changes or migrating production data.

## Current status

No SQL in this proposal has been run. No production database, live app, or `main` branch has been changed.
