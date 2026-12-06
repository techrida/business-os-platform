// Who sees review templates and cycles (P7 unit H24, AC-7): only performance.manage. Each shipped staff role is
// built from its code-default grants (DEFAULT_ROLE_PERMISSIONS), plus hr once granted performance.manage; the allowed ones list the world's cycle. Written
// self-contained (lead ruling 2026-12-06): H05's privacy matrix is not on the train yet; H05 adds this row to it.
// Run: pnpm --filter @bos/api exec vitest run src/modules/performance/performance.privacy.integration.test.ts
import 'reflect-metadata';

import {
  DEFAULT_ROLE_PERMISSIONS,
  ROLE_KEYS,
  type PerformanceTemplateSpec,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { can } from '../../platform/authz/can';
import type { NotifyService } from '../../platform/notify/notify.service';
import { buildServices, fakeCaller } from '../employees/structure/test/harness';
import { ReportingLineService } from '../employees/structure/reporting-line.service';
import { PerformanceCyclesService } from './cycles.service';
import type { PerformanceCaller } from './performance.caller';
import { CLOCK, performanceWorld, type PerformanceWorld } from './test/performance-world';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const SPEC: PerformanceTemplateSpec = {
  ratingScale: { min: 1, max: 5, labels: [] },
  sections: [
    {
      id: 's1',
      title: 'Overall',
      answeredBy: ['self', 'manager'],
      questions: [{ id: 'q1', label: 'Overall', kind: 'rating', required: true, weight: null }],
    },
  ],
  goalsEnabled: false,
};

/** Portal roles never reach staff routes. */
const PORTAL_ROLES: ReadonlySet<RoleKey> = new Set([
  'customer_user',
  'customer_admin',
  'vendor_user',
]);

let w: PerformanceWorld;
let cycleId = '';

beforeAll(async () => {
  w = await performanceWorld(drizzle as never);
  const template = await w.templates.create({ name: 'Privacy probe', spec: SPEC });
  await w.templates.publish(template.id, template.versions[0]!.id, { expectedVersion: 1 });
  cycleId = (
    await w.cycles.create({
      name: 'Privacy cycle',
      periodStart: '2026-01-01',
      periodEnd: '2026-12-31',
      templateVersionId: template.versions[0]!.id,
    })
  ).id;
});

afterAll(async () => {
  await w?.close();
});

describe('performance privacy', () => {
  it('V1 templates and cycles: only performance.manage', async () => {
    const allowed: string[] = [];
    // hr ships without performance.manage: Kuu grants it to the named holders (card A-11, 0355), so it is probed
    // with the grant added, the way it holds it once given.
    const probes: [string, Map<string, Scope>][] = ROLE_KEYS.filter(
      (r) => !PORTAL_ROLES.has(r),
    ).map((role) => [
      role,
      new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role]) as [string, Scope][]),
    ]);
    const hrGranted = new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS.hr) as [string, Scope][]);
    hrGranted.set('performance.manage', 'all');
    probes.push(['hr with performance.manage', hrGranted]);
    for (const [role, grants] of probes) {
      const caller = fakeCaller(w.a1, grants);
      if (!can(caller.current().principal, 'performance.manage').allowed) continue;
      allowed.push(role);
      const cycles = new PerformanceCyclesService(
        w.a1.db,
        caller as unknown as PerformanceCaller,
        buildServices(w.a1, caller).employees,
        new ReportingLineService(),
        w.notify as unknown as NotifyService,
        CLOCK,
      );
      expect(
        (await cycles.list()).map((c) => c.id),
        role,
      ).toContain(cycleId);
    }
    expect(allowed.sort()).toEqual(['founder', 'hr with performance.manage']);
  });
});
