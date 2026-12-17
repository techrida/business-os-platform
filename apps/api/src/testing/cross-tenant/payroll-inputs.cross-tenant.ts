// Record builders of the cross-tenant suite for the payroll-input register routes (P7 H23): one manual input, one
// draft register and one exception of tenant A. Each build uses its own period, employee and number.
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder, type CrossTenantContext } from './builder';

type Scope = { tenantId: string; organizationId: string };

async function buildPeriodAndEmployee(
  ctx: CrossTenantContext,
  scope: Scope,
): Promise<{ employeeId: string; periodId: string }> {
  return inBuilderTx(ctx, scope, async (client) => {
    const employee = await client.query<{ id: string }>(
      `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, status, created_by)
       VALUES ($1, $2, $3, 'Cross tenant payroll fixture', 'active', $4) RETURNING id`,
      [scope.tenantId, scope.organizationId, `XT-${randomUUID()}`, ctx.userA],
    );
    const attendanceSeed = await client.query<{ start_date: string; bs_year: number }>(
      `SELECT GREATEST(COALESCE(MAX(period_end) + 1, DATE '2200-01-01'), DATE '2200-01-01')::text AS start_date,
              GREATEST(COALESCE(MAX(bs_year), 2999), 2999) + 1 AS bs_year
       FROM app.attendance_periods WHERE tenant_id = $1 AND organization_id = $2`,
      [scope.tenantId, scope.organizationId],
    );
    const attendancePeriod = attendanceSeed.rows[0]!;
    const period = await client.query<{ id: string }>(
      `INSERT INTO app.attendance_periods
         (tenant_id, organization_id, period_start, period_end, bs_year, bs_month, status, lock_count, locked_by, locked_at)
       VALUES ($1, $2, $3::date, $3::date + 10, $4, 1, 'locked', 1, $5, now())
       RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        attendancePeriod.start_date,
        attendancePeriod.bs_year,
        ctx.userA,
      ],
    );
    return {
      employeeId: employee.rows[0]!.id,
      periodId: period.rows[0]!.id,
    };
  });
}

async function buildRegister(ctx: CrossTenantContext): Promise<{ id: string }> {
  const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
  const { periodId } = await buildPeriodAndEmployee(ctx, scope);
  const id = await inBuilderTx(ctx, scope, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.payroll_input_registers
         (tenant_id, organization_id, period_id, version_no, status, built_by)
       VALUES ($1, $2, $3, 1, 'draft', $4) RETURNING id`,
      [scope.tenantId, scope.organizationId, periodId, ctx.userA],
    );
    return rows[0]!.id;
  });
  return { id };
}

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/payroll-inputs/manual'],
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      const { employeeId, periodId } = await buildPeriodAndEmployee(ctx, scope);
      const id = await inBuilderTx(ctx, scope, async (client) => {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO app.payroll_manual_inputs
             (tenant_id, organization_id, employee_id, period_id, kind, amount_npr, reason, status, entered_by)
           VALUES ($1, $2, $3, $4, 'deduction', '250.00', 'Cross tenant probe', 'draft', $5)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, employeeId, periodId, ctx.userA],
        );
        return rows[0]!.id;
      });
      return { id };
    },
    bodies: {
      'PATCH /v1/payroll-inputs/manual/:id': {
        expectedVersion: 1,
        input: { reason: 'Cross tenant probe' },
      },
      'POST /v1/payroll-inputs/manual/:id/approve': { expectedVersion: 1 },
      'POST /v1/payroll-inputs/manual/:id/cancel': { expectedVersion: 1 },
    },
  },
  {
    families: ['/v1/payroll-inputs/registers'],
    build: buildRegister,
    bodies: {
      'POST /v1/payroll-inputs/registers/:id/rebuild': { expectedVersion: 1 },
      'POST /v1/payroll-inputs/registers/:id/lock': { expectedVersion: 1 },
      'POST /v1/payroll-inputs/registers/:id/reopen-request': {
        expectedVersion: 1,
        scope: 'register_only',
        reason: 'Cross tenant probe',
      },
    },
  },
  {
    families: ['/v1/payroll-inputs/exceptions'],
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      const { id: registerId } = await buildRegister(ctx);
      const id = await inBuilderTx(ctx, scope, async (client) => {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO app.payroll_input_exceptions
             (tenant_id, organization_id, register_id, code, severity, detail)
           VALUES ($1, $2, $3, 'no_join_date', 'blocker', 'Cross tenant probe')
           RETURNING id`,
          [scope.tenantId, scope.organizationId, registerId],
        );
        return rows[0]!.id;
      });
      return { id };
    },
    bodies: {
      'POST /v1/payroll-inputs/exceptions/:id/waive': {
        expectedVersion: 1,
        reason: 'Cross tenant probe',
      },
    },
  },
];
