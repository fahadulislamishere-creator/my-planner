const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const sql = fs.readFileSync(
  "supabase/migrations/20261221000000_create_planner_e2ee_keys.sql",
  "utf8"
).toLowerCase();

test("E2EE metadata table is account-owned and RLS protected", () => {
  assert.match(sql, /create table if not exists public\.planner_e2ee_keys/);
  assert.match(sql, /user_id uuid primary key references auth\.users\(id\) on delete cascade/);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /force row level security/);
  assert.match(sql, /\(select auth\.uid\(\)\) = user_id/);
});

test("authenticated UPDATE policy constrains both old and new owner", () => {
  assert.match(sql, /for update to authenticated\s+using \(\(select auth\.uid\(\)\) = user_id\)\s+with check \(\(select auth\.uid\(\)\) = user_id\)/);
});

test("client grants are restricted and DELETE is not granted", () => {
  assert.match(sql, /revoke all on table public\.planner_e2ee_keys from anon, authenticated/);
  assert.match(sql, /grant select, insert, update on table public\.planner_e2ee_keys to authenticated/);
  assert.doesNotMatch(sql, /grant[^;]*delete[^;]*planner_e2ee_keys/);
});

test("pending and confirmed key setup states are mutually consistent", () => {
  assert.match(sql, /setup_status = 'pending' and pending_recovery_key_envelope is not null/);
  assert.match(sql, /setup_status = 'confirmed' and pending_recovery_key_envelope is null/);
});

test("migration never modifies existing planner data or broad schema defaults", () => {
  assert.doesNotMatch(sql, /\b(update|delete|truncate)\s+(from\s+)?public\.planner_data/);
  assert.doesNotMatch(sql, /alter default privileges/);
  assert.doesNotMatch(sql, /grant\s+all\s+on\s+all\s+tables/);
});
