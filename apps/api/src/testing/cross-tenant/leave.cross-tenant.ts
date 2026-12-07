// Record builders of the cross-tenant suite for the leave routes (P7 unit H11): a leave type with one rule, a leave
// year, and an employee whose ledger is read. Three builders, because the type and the year are both addressed as
// `:id`. Every write body is valid, so tenant B's 404 comes from the tenant-scoped lookup, not the body check.
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

const VERSION_ONLY = { expectedVersion: 1 };

const scopeOf = (ctx: Parameters<CrossTenantBuilder['build']>[0]) => ({
  tenantId: ctx.tenantA.tenantId,
  organizationId: ctx.tenantA.organizationId,
});

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/leave/types', '/v1/leave/types/:id/policies'],
    build: async (ctx) => {
      const scope = scopeOf(ctx);
      return inBuilderTx(ctx, scope, async (client) => {
        // The suite builds more than once: every build gets its own key.
        const type = await client.query<{ id: string }>(
          `INSERT INTO app.leave_types (tenant_id, organization_id, key, name, created_by)
           VALUES ($1, $2, $3, 'Cross tenant probe', $4)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, 'xt_' + randomUUID().slice(0, 8), ctx.userA],
        );
        const id = type.rows[0]?.id;
        if (id === undefined) throw new Error('no leave type was written');
        const policy = await client.query<{ id: string }>(
          `INSERT INTO app.leave_type_policies
             (tenant_id, organization_id, leave_type_id, effective_from, accrual_method, accrual_days, created_by)
           VALUES ($1, $2, $3, DATE '2026-01-01', 'monthly', 1.50, $4)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, id, ctx.userA],
        );
        const policyId = policy.rows[0]?.id;
        if (policyId === undefined) throw new Error('no leave rule was written');
        return { id, policyId };
      });
    },
    bodies: {
      'PATCH /v1/leave/types/:id': { expectedVersion: 1, type: { name: 'Cross tenant probe' } },
      'POST /v1/leave/types/:id/policies': {
        expectedVersion: 1,
        policy: {
          effectiveFrom: '2026-12-01',
          accrualMethod: 'monthly',
          accrualDays: '1.00',
          eligibility: {},
          allowHalfDay: true,
          allowNegative: false,
          countNonWorkingDays: false,
          payrollImpact: 'none',
        },
      },
      'POST /v1/leave/types/:id/policies/:policyId/confirm': VERSION_ONLY,
      'POST /v1/leave/types/:id/activate': VERSION_ONLY,
      'POST /v1/leave/types/:id/retire': VERSION_ONLY,
    },
  },
  {
    families: ['/v1/leave/years'],
    // Already closed, so tenant A's control call (close, the family's only route) answers 200 with the row as it is.
    build: async (ctx) => {
      const scope = scopeOf(ctx);
      const id = await inBuilderTx(ctx, scope, async (client) => {
        // The suite builds more than once: each year starts the day after the latest one ends.
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO app.leave_years (tenant_id, organization_id, label, start_date, end_date, basis, status, closed_at)
           SELECT $1, $2, $3, s.start_date, s.start_date + 9, 'fiscal_year', 'closed', now()
             FROM (SELECT coalesce(max(end_date) + 1, DATE '1990-01-01') AS start_date
                     FROM app.leave_years WHERE tenant_id = $1 AND organization_id = $2) AS s
           RETURNING id`,
          [scope.tenantId, scope.organizationId, 'XT-' + randomUUID().slice(0, 8)],
        );
        return rows[0]?.id;
      });
      if (id === undefined) throw new Error('no leave year was written');
      return { id };
    },
    bodies: {
      'POST /v1/leave/years/:id/close': VERSION_ONLY,
    },
  },
  {
    families: ['/v1/leave/balances'],
    build: async (ctx) => {
      const scope = scopeOf(ctx);
      const employeeId = await inBuilderTx(ctx, scope, async (client) => {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, employment_type, created_by)
           VALUES ($1, $2, $3, 'Cross tenant probe', 'permanent', $4)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, 'XT-' + randomUUID().slice(0, 8), ctx.userA],
        );
        return rows[0]?.id;
      });
      if (employeeId === undefined) throw new Error('no employee was written');
      return { employeeId };
    },
  },
];
