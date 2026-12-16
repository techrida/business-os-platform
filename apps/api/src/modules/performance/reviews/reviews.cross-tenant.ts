// Record builders of the cross-tenant suite for the performance review routes (P7 unit H25): a review with its
// employee, published template and open cycle, ready for the self part.
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from '../../../testing/cross-tenant/builder';

/** The client inBuilderTx hands its callback (this file may not import pg: eslint.config.mjs). */
type PoolClient = Parameters<Parameters<typeof inBuilderTx>[2]>[0];

const DEMO_REVIEW_SPEC = {
  ratingScale: {
    min: 1,
    max: 5,
    labels: [
      { value: 1, label: 'Well below expectations' },
      { value: 2, label: 'Below expectations' },
      { value: 3, label: 'Meets expectations' },
      { value: 4, label: 'Above expectations' },
      { value: 5, label: 'Well above expectations' },
    ],
  },
  sections: [
    {
      id: 'overall',
      title: 'Overall',
      answeredBy: ['self', 'manager'],
      questions: [
        {
          id: 'overall_rating',
          label: 'Overall rating',
          kind: 'rating',
          required: true,
          weight: null,
        },
        {
          id: 'highlights',
          label: 'Highlights of the period',
          kind: 'text',
          required: true,
          weight: null,
        },
      ],
    },
    {
      id: 'project_work',
      title: 'Project work',
      answeredBy: ['pm_feedback'],
      questions: [
        {
          id: 'collaboration',
          label: 'How was working together?',
          kind: 'text',
          required: true,
          weight: null,
        },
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

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/performance/reviews', '/v1/performance/reviews/:id/parts'],
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      return inBuilderTx(ctx, scope, async (client) => {
        const base = [scope.tenantId, scope.organizationId];
        const employeeId = await one(
          client,
          `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, user_id)
           VALUES ($1, $2, $3, 'Cross tenant probe', NULL) RETURNING id`,
          [...base, `XT-${randomUUID().replaceAll('-', '').slice(0, 8)}`],
        );
        const templateId = await one(
          client,
          `INSERT INTO app.performance_templates (tenant_id, organization_id, name, created_by)
           VALUES ($1, $2, $3, $4) RETURNING id`,
          [...base, `Cross tenant ${randomUUID().slice(0, 8)}`, ctx.userA],
        );
        const versionId = await one(
          client,
          `INSERT INTO app.performance_template_versions
             (tenant_id, organization_id, template_id, version_no, spec, status, published_by, published_at, created_by)
           VALUES ($1, $2, $3, 1, $4, 'published', $5, now(), $5) RETURNING id`,
          [...base, templateId, JSON.stringify(DEMO_REVIEW_SPEC), ctx.userA],
        );
        const cycleId = await one(
          client,
          `INSERT INTO app.performance_cycles
             (tenant_id, organization_id, name, period_start, period_end, template_version_id, status, opened_at, created_by)
           VALUES ($1, $2, 'Cross tenant cycle', '2026-01-01', '2026-12-31', $3, 'self_review', now(), $4) RETURNING id`,
          [...base, versionId, ctx.userA],
        );
        const reviewId = await one(
          client,
          `INSERT INTO app.performance_reviews (tenant_id, organization_id, cycle_id, employee_id)
           VALUES ($1, $2, $3, $4) RETURNING id`,
          [...base, cycleId, employeeId],
        );
        return { id: reviewId, kind: 'self' };
      });
    },
    bodies: {
      'PUT /v1/performance/reviews/:id/parts/:kind': { answers: {} },
      'POST /v1/performance/reviews/:id/parts/:kind/submit': { expectedVersion: 1 },
      'PUT /v1/performance/reviews/:id/goals': { expectedVersion: 1, goals: [] },
      'POST /v1/performance/reviews/:id/invite-pm': {
        projectId: '00000000-0000-4000-8000-000000000001',
      },
      'POST /v1/performance/reviews/:id/moderate': { expectedVersion: 1 },
      'POST /v1/performance/reviews/:id/release': { expectedVersion: 1 },
      'POST /v1/performance/reviews/:id/acknowledge': { expectedVersion: 1, disagrees: false },
      'POST /v1/performance/reviews/:id/finalise': {
        expectedVersion: 1,
        reason: 'Cross tenant probe',
      },
      'POST /v1/performance/reviews/:id/addendum': { answers: {}, note: 'Cross tenant probe' },
    },
  },
];
