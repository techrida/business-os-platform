// Strict contract and projection are independent defences against accidental extra fields.
import { randomUUID } from 'node:crypto';
import { PortalProjectSummarySchema } from '@bos/contracts';
import { expect, it } from 'vitest';
import { projectSummary } from './portal-projects.customer';

it('projects only the public fields and rejects a response with an extra internal field', () => {
  const row = {
    id: randomUUID(),
    code: 'P-1',
    name: 'Customer project',
    status: 'active' as const,
    plannedStart: null,
    plannedEnd: null,
    progressPct: 50,
    projectManagerName: 'Project lead',
    marginImpactPct: '12.5',
  };
  const view = projectSummary(row);
  expect(view).toMatchObject({ status: 'in_progress', progressPct: 50 });
  expect(view).not.toHaveProperty('marginImpactPct');
  expect(
    PortalProjectSummarySchema.safeParse({ ...view, marginImpactPct: row.marginImpactPct }).success,
  ).toBe(false);
  expect(projectSummary({ ...row, status: 'cancelled' })).toBeNull();
});
