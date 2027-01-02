import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  ACTIVITY_ROUTES,
  matchActivityRoute,
} from '../../packages/contracts/src/constants/activity-routes.ts';

test('packed registry preserves every inventory code, priority and exclusion', () => {
  const { routes } = JSON.parse(
    readFileSync(new URL('../../docs/activity-coverage.json', import.meta.url), 'utf8'),
  );
  assert.equal(
    Object.values(ACTIVITY_ROUTES).flat().length,
    routes.filter((r) => r.tier !== 'excluded').length,
  );
  for (const { surface, routePattern, routeCode, tier } of routes) {
    const entry = ACTIVITY_ROUTES[surface].find((e) => e.pattern === routePattern);
    if (tier === 'excluded') assert.equal(entry, undefined);
    else assert.deepEqual(entry, { pattern: routePattern, code: routeCode, tier });
    const path = routePattern.replace(/:[^/]+/g, 'example') + '?test=ignored#ignored';
    assert.equal(matchActivityRoute(surface, path), tier === 'excluded' ? null : routeCode, path);
  }
});
