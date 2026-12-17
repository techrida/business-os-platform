import { randomUUID } from 'node:crypto';

import {
  createStaffUser,
  createTenantWithEntity,
  type FixturePool,
  inFixtureTx,
} from './fixtures.js';

export interface PayrollBaseOptions {
  month?: number;
  bsMonth?: number;
  start?: string;
  end?: string;
  actorAsUser?: boolean;
  includeEmployee?: boolean;
  employeeName?: string;
  employeeStatus?: string;
  includeComponent?: boolean;
  runStatus?: 'draft' | 'locked';
}

export interface PayrollBase {
  tenantId: string;
  organizationId: string;
  idpOrgId: string;
  userId: string;
  fiscalPeriodId: string;
  attendancePeriodId: string;
  registerId: string;
  employeeId?: string;
  componentId?: string;
  versionId?: string;
  runId?: string;
}

/** Seeds a tenant, staff user, fiscal year/period, locked attendance period, and locked payroll input register. */
export async function createPayrollBase(
  pool: FixturePool,
  options: PayrollBaseOptions = {},
): Promise<PayrollBase> {
  const month = options.month ?? 1;
  const bsMonth = options.bsMonth ?? month;
  const start = options.start ?? '2026-07-17';
  const end = options.end ?? '2026-08-16';

  const tenant = await createTenantWithEntity(pool);
  const scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  const { userId } = await createStaffUser(pool, { ...scope, idpOrgId: tenant.idpOrgId });
  const txScope = options.actorAsUser ? { ...scope, actor: { kind: 'user', id: userId } } : scope;

  const ids = await inFixtureTx(pool, txScope, async (c) => {
    const fy = await c.query<{ id: string }>(
      `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
       VALUES ($1, $2, '2083/84', '2026-07-17', '2027-07-16') RETURNING id`,
      [scope.tenantId, scope.organizationId],
    );
    const fp = await c.query<{ id: string }>(
      `INSERT INTO app.fiscal_periods
         (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
       VALUES ($1, $2, $3, $4, 2083, $5, $6, $7, $8) RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        fy.rows[0]!.id,
        month,
        bsMonth,
        `Month ${month}`,
        start,
        end,
      ],
    );
    const ap = await c.query<{ id: string }>(
      `INSERT INTO app.attendance_periods
         (tenant_id, organization_id, period_start, period_end, bs_year, bs_month, status, locked_at, locked_by)
       VALUES ($1, $2, $3, $4, 2083, $5, 'locked', now(), $6) RETURNING id`,
      [scope.tenantId, scope.organizationId, start, end, bsMonth, userId],
    );
    const reg = await c.query<{ id: string }>(
      `INSERT INTO app.payroll_input_registers
         (tenant_id, organization_id, period_id, status, locked_at, locked_by, source_digest, version_no, built_by)
       VALUES ($1, $2, $3, 'locked', now(), $4, 'digest', 1, $4) RETURNING id`,
      [scope.tenantId, scope.organizationId, ap.rows[0]!.id, userId],
    );

    let employeeId: string | undefined;
    if (options.includeEmployee) {
      const emp = await c.query<{ id: string }>(
        `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, status)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [
          scope.tenantId,
          scope.organizationId,
          `E-${randomUUID().slice(0, 8)}`,
          options.employeeName ?? 'Rich Moneyworth',
          options.employeeStatus ?? 'active',
        ],
      );
      employeeId = emp.rows[0]!.id;
    }

    let componentId: string | undefined;
    let versionId: string | undefined;
    if (options.includeComponent) {
      const comp = await c.query<{ id: string }>(
        `INSERT INTO app.payroll_components
           (tenant_id, organization_id, code, name, kind, calc, sort)
         VALUES ($1, $2, $3, 'Basic salary', 'earning', 'fixed', 10) RETURNING id`,
        [scope.tenantId, scope.organizationId, `BASIC_${randomUUID().slice(0, 6).toUpperCase()}`],
      );
      const ver = await c.query<{ id: string }>(
        `INSERT INTO app.payroll_component_versions
           (tenant_id, organization_id, component_id, effective_from, is_example, created_by)
         VALUES ($1, $2, $3, '2026-07-17', false, $4) RETURNING id`,
        [scope.tenantId, scope.organizationId, comp.rows[0]!.id, userId],
      );
      componentId = comp.rows[0]!.id;
      versionId = ver.rows[0]!.id;
    }

    let runId: string | undefined;
    if (options.runStatus !== undefined) {
      const lockedAt = options.runStatus === 'locked' ? 'now()' : 'NULL';
      const run = await c.query<{ id: string }>(
        `INSERT INTO app.payroll_runs
           (tenant_id, organization_id, fiscal_period_id, run_version, kind, is_trial,
            input_register_id, input_register_version, status, prepared_by, locked_at)
         VALUES ($1, $2, $3, 1, 'regular', false, $4, 1, $5, $6, ${lockedAt}) RETURNING id`,
        [
          scope.tenantId,
          scope.organizationId,
          fp.rows[0]!.id,
          reg.rows[0]!.id,
          options.runStatus,
          userId,
        ],
      );
      runId = run.rows[0]!.id;
    }

    return {
      fiscalPeriodId: fp.rows[0]!.id,
      attendancePeriodId: ap.rows[0]!.id,
      registerId: reg.rows[0]!.id,
      ...(employeeId !== undefined ? { employeeId } : {}),
      ...(componentId !== undefined ? { componentId } : {}),
      ...(versionId !== undefined ? { versionId } : {}),
      ...(runId !== undefined ? { runId } : {}),
    };
  });

  return { ...scope, idpOrgId: tenant.idpOrgId, userId, ...ids };
}
