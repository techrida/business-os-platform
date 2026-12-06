// Unit tests of the cross-tenant matching rules in match.ts: what a route family is, how a template is filled,
// and which coverage problems the suite reports. Pure functions; no database is used.
// Run with: pnpm --filter @bos/api exec vitest run src/testing/cross-tenant/match.test.ts
import { describe, expect, it } from 'vitest';

import type { CrossTenantBuilder } from './builder';
import {
  checkCoverage,
  CROSS_TENANT_NOT_RECORDS,
  familyOf,
  fillTemplate,
  isAddressable,
  pickControlRoute,
  uncoveredFamilies,
  type SweepRoute,
} from './match';

const route = (key: string): SweepRoute => {
  const [method = '', template = ''] = key.split(' ');
  return { method, template };
};

const builder = (...families: string[]): CrossTenantBuilder => ({
  families,
  build: () => Promise.resolve({}),
});

describe('cross-tenant matching', () => {
  it.each([
    ['/v1/admin/departments/:id', '/v1/admin/departments'],
    ['/v1/admin/departments/:id/retire', '/v1/admin/departments'],
    ['/v1/pm/projects/:projectId/cycles/:id', '/v1/pm/projects/:projectId/cycles'],
    ['/v1/pm/projects/:projectId/cycles', '/v1/pm/projects'],
    ['/v1/vendors/:id/bank-accounts/:accountId/evidence', '/v1/vendors/:id/bank-accounts'],
    ['/v1/me', '/v1/me'],
  ])('familyOf cuts the template before its last parameter: %s', (template, family) => {
    expect(familyOf(template)).toBe(family);
  });

  it('isAddressable is true only with a parameter', () => {
    expect(isAddressable('/v1/me')).toBe(false);
    expect(isAddressable('/v1/admin/departments')).toBe(false);
    expect(isAddressable('/v1/admin/departments/:id')).toBe(true);
    expect(isAddressable('/v1/pm/projects/:projectId/cycles')).toBe(true);
  });

  it('fillTemplate fills every parameter and encodes it', () => {
    expect(fillTemplate('/v1/a/:id/b/:n', { id: 'x y', n: '7' })).toBe('/v1/a/x%20y/b/7');
  });

  it('fillTemplate names the missing parameter', () => {
    expect(() => fillTemplate('/v1/a/:id/b/:lineId', { id: '1' })).toThrow(
      'cross-tenant: no value for :lineId in /v1/a/:id/b/:lineId',
    );
  });

  it('a family with no builder and not pending is a problem', () => {
    const problems = checkCoverage([route('GET /v1/a/:id'), route('POST /v1/a/:id/x')], [], [], {});
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ rule: 'no_builder', family: '/v1/a' });
    expect(problems[0]?.detail).toContain('GET /v1/a/:id');
    expect(problems[0]?.detail).toContain('POST /v1/a/:id/x');
  });

  it('a built family and a pending family are both accepted', () => {
    const routes = [route('GET /v1/a/:id'), route('PATCH /v1/b/:id')];
    expect(checkCoverage(routes, [builder('/v1/a')], ['/v1/b'], {})).toEqual([]);
    expect(
      checkCoverage([...routes, route('GET /v1/c')], [builder('/v1/a')], ['/v1/b'], {}),
    ).toEqual([]);
  });

  it('a family whose parameter is not a record is covered by its ruling alone', () => {
    const routes = [route('GET /v1/a/:id'), route('GET /v1/r/:key')];
    expect(checkCoverage(routes, [builder('/v1/a')], [], { '/v1/r': 'R-0: a code key' })).toEqual(
      [],
    );
  });

  it.each([
    ['with a builder', [builder('/v1/a'), builder('/v1/r')], [], 'not_record_and_covered', '/v1/r'],
    ['while pending', [builder('/v1/a')], ['/v1/r'], 'not_record_and_covered', '/v1/r'],
  ] as const)('a family not a record is a problem %s', (_name, builders, pending, rule, family) => {
    const problems = checkCoverage(
      [route('GET /v1/a/:id'), route('GET /v1/r/:key')],
      builders,
      pending,
      { '/v1/r': 'R-0: a code key' },
    );
    expect(problems).toContainEqual(expect.objectContaining({ rule, family }));
  });

  it('a family not a record with no route is stale', () => {
    expect(
      checkCoverage([route('GET /v1/a/:id')], [builder('/v1/a')], [], { '/v1/z': 'R-0: gone' }),
    ).toEqual([expect.objectContaining({ rule: 'stale_not_record', family: '/v1/z' })]);
  });

  it('the shipped list names a ruling for each family', () => {
    for (const reason of Object.values(CROSS_TENANT_NOT_RECORDS))
      expect(reason).toMatch(/^R-\d+: /);
  });

  it.each([
    ['a family pending and built', [builder('/v1/a')], ['/v1/a'], 'pending_and_built', '/v1/a'],
    ['a pending family with no route', [builder('/v1/a')], ['/v1/z'], 'stale_pending', '/v1/z'],
    [
      'a builder family with no route',
      [builder('/v1/a'), builder('/v1/z')],
      [],
      'stale_builder',
      '/v1/z',
    ],
    [
      'two builders for one family',
      [builder('/v1/a'), builder('/v1/a')],
      [],
      'two_builders',
      '/v1/a',
    ],
  ] as const)('the pending list can only shrink: %s', (_name, builders, pending, rule, family) => {
    expect(checkCoverage([route('GET /v1/a/:id')], builders, pending, {})).toEqual([
      expect.objectContaining({ rule, family }),
    ]);
  });

  it('uncoveredFamilies is sorted and has no duplicates', () => {
    const routes = [
      route('GET /v1/b/:id'),
      route('GET /v1/a/:id'),
      route('POST /v1/a/:id/x'),
      route('GET /v1/c/:id'),
    ];
    expect(uncoveredFamilies(routes, [builder('/v1/c')])).toEqual(['/v1/a', '/v1/b']);
  });

  it.each([
    [['POST /v1/a/:id/x', 'GET /v1/a/:id'], 'GET /v1/a/:id'],
    [['POST /v1/a/:id/x', 'PATCH /v1/a/:id'], 'PATCH /v1/a/:id'],
    [['DELETE /v1/a/:id', 'POST /v1/a/:id/x'], 'POST /v1/a/:id/x'],
    [[], undefined],
  ] as const)(
    'pickControlRoute prefers GET, then PATCH, PUT, POST, DELETE: %j',
    (keys, expected) => {
      expect(pickControlRoute(keys.map(route))).toEqual(
        expected === undefined ? undefined : route(expected),
      );
    },
  );
});
