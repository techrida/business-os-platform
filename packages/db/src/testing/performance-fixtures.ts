import { randomUUID } from 'node:crypto';

import {
  createStaffUser,
  createTenantWithEntity,
  inFixtureTx,
  type FixturePool,
  type TenantWithEntity,
} from './fixtures.js';

export const PERFORMANCE_TEST_SPEC = {
  ratingScale: { min: 1, max: 5, labels: [{ value: 3, label: 'Meets expectations' }] },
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
      ],
    },
  ],
  goalsEnabled: true,
};

export async function insertScopedRow(
  pool: FixturePool,
  scope: { tenantId: string; organizationId: string },
  table: string,
  values: Record<string, unknown>,
): Promise<string> {
  const row = { tenant_id: scope.tenantId, organization_id: scope.organizationId, ...values };
  const columns = Object.keys(row);
  const sql = `INSERT INTO ${table} (${columns.map((key) => `"${key}"`).join(', ')})
    VALUES (${columns.map((_, index) => `$${index + 1}`).join(', ')}) RETURNING id`;
  const { rows } = await inFixtureTx(pool, scope, (client) =>
    client.query<{ id: string }>(sql, Object.values(row)),
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error(`no row inserted into ${table}`);
  return id;
}

export interface PerformanceReviewBaseWorld {
  scope: TenantWithEntity;
  userId: string;
  employeeId: string;
  otherEmployeeId: string;
  cycleId: string;
  reviewId: string;
}

export async function createPerformanceReviewBaseWorld(
  pool: FixturePool,
): Promise<PerformanceReviewBaseWorld> {
  const scope = await createTenantWithEntity(pool);
  const { userId } = await createStaffUser(pool, scope);
  const employeeId = await insertScopedRow(pool, scope, 'app.employees', {
    employee_no: `E-${randomUUID().slice(0, 8)}`,
    legal_name: 'Anita Break',
  });
  const otherEmployeeId = await insertScopedRow(pool, scope, 'app.employees', {
    employee_no: `E-${randomUUID().slice(0, 8)}`,
    legal_name: 'Manny Jer',
  });
  const templateId = await insertScopedRow(pool, scope, 'app.performance_templates', {
    name: 'Annual review',
    created_by: userId,
  });
  const versionId = await insertScopedRow(pool, scope, 'app.performance_template_versions', {
    template_id: templateId,
    version_no: 1,
    spec: JSON.stringify(PERFORMANCE_TEST_SPEC),
    status: 'published',
    published_by: userId,
    published_at: new Date().toISOString(),
    created_by: userId,
  });
  const cycleId = await insertScopedRow(pool, scope, 'app.performance_cycles', {
    name: 'Annual review 2026',
    period_start: '2026-01-01',
    period_end: '2026-12-31',
    template_version_id: versionId,
    status: 'self_review',
    opened_at: new Date().toISOString(),
    created_by: userId,
  });
  const reviewId = await insertScopedRow(pool, scope, 'app.performance_reviews', {
    cycle_id: cycleId,
    employee_id: employeeId,
    manager_employee_id: otherEmployeeId,
  });
  return { scope, userId, employeeId, otherEmployeeId, cycleId, reviewId };
}
