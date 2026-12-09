// Record builders of the cross-tenant suite for the performance routes (P7 unit H24): a template with its draft
// version 1, and a draft cycle on a published version.
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder, type CrossTenantContext } from './builder';

/** The client inBuilderTx hands its callback (this file may not import pg: eslint.config.mjs). */
type PoolClient = Parameters<Parameters<typeof inBuilderTx>[2]>[0];

const SPEC = {
  ratingScale: { min: 1, max: 5, labels: [{ value: 3, label: 'Meets expectations' }] },
  sections: [
    {
      id: 's1',
      title: 'Overall',
      answeredBy: ['self', 'manager'],
      questions: [
        { id: 'q1', label: 'Overall rating', kind: 'rating', required: true, weight: null },
      ],
    },
  ],
  goalsEnabled: true,
};

async function one(client: PoolClient, text: string, values: unknown[]): Promise<string> {
  const { rows } = await client.query<{ id: string }>(text, values);
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('cross-tenant: nothing was written');
  return id;
}

/** A template and its version 1 in tenant A (published when asked), and a draft cycle on it when published. */
function buildPerformance(ctx: CrossTenantContext, published: boolean) {
  const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
  return inBuilderTx(ctx, scope, async (client) => {
    const base = [scope.tenantId, scope.organizationId];
    const templateId = await one(
      client,
      `INSERT INTO app.performance_templates (tenant_id, organization_id, name, created_by)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [...base, `XT template ${randomUUID().slice(0, 8)}`, ctx.userA],
    );
    const versionId = await one(
      client,
      published
        ? `INSERT INTO app.performance_template_versions
             (tenant_id, organization_id, template_id, version_no, spec, status, published_by, published_at, created_by)
           VALUES ($1, $2, $3, 1, $4, 'published', $5, now(), $5) RETURNING id`
        : `INSERT INTO app.performance_template_versions
             (tenant_id, organization_id, template_id, version_no, spec, created_by)
           VALUES ($1, $2, $3, 1, $4, $5) RETURNING id`,
      [...base, templateId, JSON.stringify(SPEC), ctx.userA],
    );
    const cycleId = published
      ? await one(
          client,
          `INSERT INTO app.performance_cycles
             (tenant_id, organization_id, name, period_start, period_end, template_version_id, created_by)
           VALUES ($1, $2, 'Cross tenant probe', '2026-01-01', '2026-12-31', $3, $4) RETURNING id`,
          [...base, versionId, ctx.userA],
        )
      : '';
    return { templateId, versionId, cycleId };
  });
}

const VERSION = { expectedVersion: 1 };

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/performance/templates'],
    build: async (ctx) => ({ id: (await buildPerformance(ctx, false)).templateId }),
    bodies: { 'POST /v1/performance/templates/:id/versions': { expectedVersion: 1, spec: SPEC } },
  },
  {
    families: ['/v1/performance/templates/:id/versions'],
    build: async (ctx) => {
      const built = await buildPerformance(ctx, false);
      return { id: built.templateId, versionId: built.versionId };
    },
    bodies: { 'POST /v1/performance/templates/:id/versions/:versionId/publish': VERSION },
  },
  {
    families: ['/v1/performance/cycles'],
    build: async (ctx) => ({ id: (await buildPerformance(ctx, true)).cycleId }),
    bodies: {
      'PATCH /v1/performance/cycles/:id': { expectedVersion: 1, cycle: { name: 'Probe' } },
      'PUT /v1/performance/cycles/:id/participants': { expectedVersion: 1, employeeIds: [] },
      'POST /v1/performance/cycles/:id/open': VERSION,
      'POST /v1/performance/cycles/:id/advance': VERSION,
      'POST /v1/performance/cycles/:id/close': VERSION,
      'POST /v1/performance/cycles/:id/discard': VERSION,
    },
  },
];
