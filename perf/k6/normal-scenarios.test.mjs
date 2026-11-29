import assert from 'node:assert/strict';
import test from 'node:test';
import { normalScenarios } from './lib/normal-scenarios.mjs';

test('one of the K6_STAFF people saves settings all run long', () => {
  const scenarios = normalScenarios(25, '20m');
  assert.equal(scenarios.settings.vus, 1);
  assert.equal(scenarios.settings.exec, 'administer');
  assert.equal(scenarios.staff.vus + scenarios.settings.vus, 25);
  assert.equal(scenarios.settings.duration, scenarios.staff.duration);
});

test('refuses a head count that leaves nobody for the rest of the mix', () => {
  assert.throws(() => normalScenarios(1, '20m'), /between 2 and 50/);
  assert.throws(() => normalScenarios(51, '20m'), /between 2 and 50/);
});
