# E2EE envelope storage design (proposal only)

Status: design document. No database schema, policies, rows, or live application code have been changed.

## Correct Supabase project mapping

The branch's `index.html` sets `SUPABASE_URL` to `https://qapcnluskmyfewssbsfi.supabase.co`. This maps to the Supabase project **My planner Project** (`qapcnluskmyfewssbsfi`), not the separately connected project named **My Planner**.

Read-only inspection of the mapped project found:
- `public.planner_data`: `user_id uuid` primary key/FK to `auth.users(id)`, `data jsonb`, `updated_at timestamptz`.
- RLS is enabled.
- SELECT, INSERT, UPDATE and DELETE policies are scoped to `auth.uid() = user_id`; UPDATE has both USING and WITH CHECK.
- Existing planner records are present. They must be treated as legacy plaintext until a separately approved, verified migration.

## Proposed separate table

Prefer a dedicated `public.planner_e2ee_keys` table rather than mixing key metadata with planner payload rows:

| Column | Type | Purpose |
| --- | --- | --- |
| `user_id` | `uuid primary key references auth.users(id) on delete cascade` | One envelope record per account |
| `password_envelope` | `jsonb not null` | DEK wrapped by password-derived key |
| `recovery_envelope` | `jsonb not null` | DEK wrapped by recovery key |
| `pending_recovery_key_envelope` | `jsonb null` | Temporary encrypted recovery-code reconstruction material during setup |
| `setup_status` | `text not null check in ('pending','confirmed')` | Prevents sync until recovery confirmation |
| `envelope_version` | `integer not null` | Envelope format version |
| `updated_at` | `timestamptz not null default now()` | Audit/concurrency metadata |

No plaintext password, raw DEK, recovery code, or planner content belongs in this table.

## Access model

- Enable RLS.
- Grant only the minimum Data API privileges needed by the browser client.
- SELECT, INSERT and UPDATE policies must target `authenticated` and enforce `(select auth.uid()) = user_id`.
- UPDATE must include both USING and WITH CHECK. No cross-account access.
- Do not add a DELETE policy for ordinary client access; account deletion can cascade from `auth.users`.
- Inspect actual grants/default privileges before creating the table. RLS does not replace grants.
- Avoid SECURITY DEFINER functions for this workflow.

## Atomic setup confirmation

Use one conditional UPDATE statement through the authenticated Supabase client:
- Filter by the current `user_id`, `setup_status = 'pending'`, and exact `pending_recovery_key_envelope` value observed by the client.
- Update only `setup_status = 'confirmed'`, clear `pending_recovery_key_envelope`, and set `updated_at`.
- Request the updated row and treat zero returned rows as a failed/stale compare-and-set.
- Read back and verify the confirmed state before enabling planner sync.
- Retry safely by reading first: if the exact envelopes are already confirmed and the pending field is null, finish without attempting another update.

This is an atomic compare-and-set because the predicate and update execute as one SQL statement. It is not a privileged RPC.

## Rollout safeguards

1. Confirm this is the correct Supabase project and review its current grants/default privileges.
2. Prepare a reviewed migration in the repository only after the user separately approves a schema draft.
3. Test RLS with two authenticated test users: each may read/write only their own row; anonymous and cross-user access must fail.
4. Test concurrent setup attempts: only one INSERT may win; a second must fail without replacing envelopes.
5. Test confirmation races and retry-after-response-loss.
6. Do not enable E2EE for existing accounts until plaintext backup, recovery, encryption, read-back verification, and old-client write prevention are proven.
7. No live DDL, data migration, or production write is authorized by this proposal.


## Repository adapter prototype

`e2ee-envelope-store.js` defines an injected repository contract for reading envelopes, creating a setup only if absent, and confirming pending setup. It deliberately performs no network/database calls. The repository's `insertIfAbsent` must rely on the database unique key; `confirmPending` must perform one conditional SQL UPDATE matching account ID, pending status, and exact pending envelope. The adapter validates read-back and rejects stale state. Mock tests cover isolation, duplicate/concurrent setup, conditional confirmation, retry, and malformed rows. This does not prove real Supabase RLS or database atomicity; those require integration tests against a disposable test project before any production migration.


## Additional read-only privilege audit (2026-12-20)

The configured project's current `planner_data` grants include broad table privileges for `authenticated` (including TRUNCATE, REFERENCES and TRIGGER), although the row policies scope ordinary row operations by owner. This is an existing privilege-hardening concern and was not changed in this E2EE work. RLS does not filter TRUNCATE in the same way as row-level UPDATE/DELETE; review this separately with a carefully scoped migration and regression tests.

The project's `public` schema default privileges currently grant new tables broad CRUD/table privileges to both `anon` and `authenticated` for the observed object owners (`postgres` and `supabase_admin`). Therefore, merely creating the proposed table and enabling RLS is insufficient. The reviewed migration must explicitly revoke all table privileges on the new E2EE table from `anon`, then grant only SELECT, INSERT and UPDATE to `authenticated`, before relying on owner-scoped RLS policies. Do not alter schema-wide default privileges as part of this feature; that could affect unrelated future tables. Verify effective grants after migration using `information_schema.role_table_grants` and test anonymous denial.


The prototype now validates the expected versioned ciphertext envelope formats (password-wrapped DEK, recovery-wrapped DEK, and pending recovery-key envelope) before asking the repository to persist them. It rejects arbitrary objects and malformed records. This is structural validation only; cryptographic authenticity is still verified by decrypting with the appropriate key during setup/recovery.


## Read-back validation and JSONB equality

The repository adapter treats the values returned from Supabase as untrusted input: it validates the versioned format of all three envelopes on every read, not only on initial creation. The adapter's equality checks canonicalize JSON object keys before comparison. This matters because PostgreSQL jsonb does not preserve object-key order; a read-back can be semantically identical while serializing keys in a different order. Arrays retain their order.

The confirmPending repository method receives the account ID and the exact pending envelope observed by the adapter. Its implementation must pass both as predicates to one database UPDATE, not perform a read followed by an unconditional write. Unit tests verify that the adapter passes the expected arguments and rejects stale state, but they do not prove PostgreSQL atomicity or RLS. A disposable Supabase integration test remains mandatory.


## Supabase JS repository implementation (branch prototype)

`e2ee-supabase-repository.js` now implements the injected repository contract using the authenticated browser Supabase client:
- reads only the current account row;
- inserts a single setup row and treats PostgreSQL unique violation `23505` as "already exists";
- confirms setup with one UPDATE filtered by `user_id`, `setup_status = pending`, and the exact serialized JSONB pending envelope;
- returns null when the conditional update matched no row, allowing the envelope-store layer to fail closed;
- maps database snake_case columns to the adapter's camelCase record shape.

The JSONB predicate is serialized explicitly for PostgREST filter syntax; passing a JavaScript object directly to `.eq()` risks coercion to `[object Object]`. Unit tests assert that the update is one statement and that all compare-and-set predicates are included.

This is still a branch-only client adapter. It has not been run against a real disposable Supabase table, so it does not establish actual RLS, grants, PostgREST JSONB filter behavior, uniqueness under concurrency, or database atomicity. Do not wire it into planner login/sync or enable it for accounts until the proposed table exists in a disposable project and those integration tests pass.
