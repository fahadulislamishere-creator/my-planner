const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('E2EE remains fail-closed until every planner data path is integrated', () => {
  // Deliberate release guards: these describe the current known plaintext boundary.
  assert.match(html, /localStorage\\.setItem\\([\"']myplanner[\"'],\\s*JSON\\.stringify\\(state\\)\\)/);
  assert.match(html, /from\\([\"']planner_data[\"']\\)[\\s\\S]{0,180}\\.select\\([\"']data, updated_at[\"']\\)/);
  assert.match(html, /state\\s*=\\s*p\\.new\\.data/);
  assert.doesNotMatch(html, /MyPlannerE2EEApp\\.createAppController/);
});

test('E2EE app controller refuses password-only initialization', () => {
  const controller = fs.readFileSync(path.join(__dirname, '..', 'e2ee-app-controller.js'), 'utf8');
  assert.match(controller, /Use the verified recovery setup flow before enabling planner storage/);
  assert.match(controller, /Legacy migration or new-account setup is required/);
});
