// Record builder of the cross-tenant suite for payroll runs (P7 F30): one run with one payslip of tenant A, plus
// the path parameters of the payslip route. Every build uses its own fiscal year, period, register and numbers.
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder, type CrossTenantContext } from './builder';

type Scope = { tenantId: string; organizationId: string };

/** A well-formed id the payroll outputs routes accept, for bodies that must pass validation to reach the lookup. */
const PROBE_ID = '00000000-0000-4000-8000-000000000001';

async function buildRun(
  ctx: CrossTenantContext,
): Promise<{ id: string; payslipId: string; docId: string; verId: string }> {
  const scope: Scope = {
    tenantId: ctx.tenantA.tenantId,
    organizationId: ctx.tenantA.organizationId,
  };
  return inBuilderTx(ctx, scope, async (client) => {
    const suffix = randomUUID().slice(0, 8);
    const fiscalYearSeed = await client.query<{ year: number; start_date: string }>(
      `SELECT GREATEST(COALESCE(MAX(SUBSTRING(label FROM 1 FOR 4)::integer), 2999), 2999) + 1 AS year,
              GREATEST(COALESCE(MAX(end_date) + 1, DATE '2200-01-01'), DATE '2200-01-01')::text AS start_date
       FROM app.fiscal_years WHERE tenant_id = $1 AND organization_id = $2`,
      [scope.tenantId, scope.organizationId],
    );
    const fiscalYear = fiscalYearSeed.rows[0]!;
    const fyStart = fiscalYear.start_date;
    const fy = await client.query<{ id: string }>(
      `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
       VALUES ($1, $2, $3, $4::date, $4::date + 365)
       RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        `${fiscalYear.year}/${String((fiscalYear.year + 1) % 100).padStart(2, '0')}`,
        fyStart,
      ],
    );
    const fp = await client.query<{ id: string }>(
      `INSERT INTO app.fiscal_periods
         (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
       SELECT $1, $2, $3, 1, 2083, 1, $4, d, d + 30
         FROM (SELECT $5::date AS d) AS pick
       RETURNING id`,
      [scope.tenantId, scope.organizationId, fy.rows[0]!.id, `XT period ${suffix}`, fyStart],
    );
    const attendanceSeed = await client.query<{ start_date: string; bs_year: number }>(
      `SELECT GREATEST(COALESCE(MAX(period_end) + 1, DATE '2200-01-01'), DATE '2200-01-01')::text AS start_date,
              GREATEST(COALESCE(MAX(bs_year), 2999), 2999) + 1 AS bs_year
       FROM app.attendance_periods WHERE tenant_id = $1 AND organization_id = $2`,
      [scope.tenantId, scope.organizationId],
    );
    const attendancePeriod = attendanceSeed.rows[0]!;
    const ap = await client.query<{ id: string }>(
      `INSERT INTO app.attendance_periods
         (tenant_id, organization_id, period_start, period_end, bs_year, bs_month, status, locked_at, locked_by)
       VALUES ($1, $2, $3::date, $3::date + 30, $4, 1, 'locked', now(), $5)
       RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        attendancePeriod.start_date,
        attendancePeriod.bs_year,
        ctx.userA,
      ],
    );
    const reg = await client.query<{ id: string }>(
      `INSERT INTO app.payroll_input_registers
         (tenant_id, organization_id, period_id, version_no, status, locked_at, locked_by, source_digest, built_by)
       VALUES ($1, $2, $3, 1, 'locked', now(), $4, 'cross-tenant', $4) RETURNING id`,
      [scope.tenantId, scope.organizationId, ap.rows[0]!.id, ctx.userA],
    );
    const emp = await client.query<{ id: string }>(
      `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, status, created_by)
       VALUES ($1, $2, $3, 'Cross tenant payroll run fixture', 'active', $4) RETURNING id`,
      [scope.tenantId, scope.organizationId, `XT-${suffix}`, ctx.userA],
    );
    const comp = await client.query<{ id: string }>(
      `INSERT INTO app.payroll_components (tenant_id, organization_id, code, name, kind, calc, sort)
       VALUES ($1, $2, $3, 'Cross tenant basic', 'earning', 'fixed', 1) RETURNING id`,
      [scope.tenantId, scope.organizationId, `XT_${suffix.toUpperCase()}`],
    );
    const ver = await client.query<{ id: string }>(
      `INSERT INTO app.payroll_component_versions
         (tenant_id, organization_id, component_id, effective_from, is_example, created_by)
       VALUES ($1, $2, $3, '2000-01-01', false, $4) RETURNING id`,
      [scope.tenantId, scope.organizationId, comp.rows[0]!.id, ctx.userA],
    );
    const run = await client.query<{ id: string }>(
      `INSERT INTO app.payroll_runs
         (tenant_id, organization_id, fiscal_period_id, run_version, kind, is_trial,
          input_register_id, input_register_version, status, prepared_by)
       VALUES ($1, $2, $3, 1, 'regular', false, $4, 1, 'draft', $5) RETURNING id`,
      [scope.tenantId, scope.organizationId, fp.rows[0]!.id, reg.rows[0]!.id, ctx.userA],
    );
    const payslip = await client.query<{ id: string }>(
      `INSERT INTO app.payslips (tenant_id, organization_id, run_id, employee_id, gross, deductions, net)
       VALUES ($1, $2, $3, $4, 100.00, 0.00, 100.00) RETURNING id`,
      [scope.tenantId, scope.organizationId, run.rows[0]!.id, emp.rows[0]!.id],
    );
    await client.query(
      `INSERT INTO app.payslip_lines
         (tenant_id, organization_id, payslip_id, component_id, component_version_id, inputs, amount)
       VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, 100.00)`,
      [
        scope.tenantId,
        scope.organizationId,
        payslip.rows[0]!.id,
        comp.rows[0]!.id,
        ver.rows[0]!.id,
      ],
    );
    const documentId = randomUUID();
    const versionId = randomUUID();
    await client.query(
      `INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id, created_by)
       VALUES ($1, $2, $3, 'salary_payout', $4, $5)`,
      [documentId, scope.tenantId, scope.organizationId, run.rows[0]!.id, ctx.userA],
    );
    await client.query(
      `INSERT INTO app.document_versions
         (id, tenant_id, organization_id, document_id, version, filename, declared_mime, size_bytes,
          storage_key, status)
       VALUES ($1, $2, $3, $4, 1, 'proof.pdf', 'application/pdf', 1024, $5, 'clean')`,
      [
        versionId,
        scope.tenantId,
        scope.organizationId,
        documentId,
        `${scope.tenantId}/${versionId}`,
      ],
    );
    return {
      id: run.rows[0]!.id,
      payslipId: payslip.rows[0]!.id,
      docId: documentId,
      verId: versionId,
    };
  });
}

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: [
      '/v1/payroll/runs',
      '/v1/payroll/runs/:id/payslips',
      '/v1/payroll/runs/:id/payout-proof-files/:docId/versions',
    ],
    build: buildRun,
    controlRoute: 'GET /v1/payroll/runs/:id',
    bodies: {
      'POST /v1/payroll/runs/:id/calculate': { expectedVersion: 1 },
      'POST /v1/payroll/runs/:id/payslips/publish': { expectedVersion: 1, notify: false },
      'POST /v1/payroll/runs/:id/payslips/unpublish': {
        expectedVersion: 1,
        reason: 'Cross-tenant probe',
      },
      'POST /v1/payroll/runs/:id/submit': { expectedVersion: 1 },
      'POST /v1/payroll/runs/:id/cancel': { expectedVersion: 1, reason: 'Cross tenant probe' },
      'POST /v1/payroll/runs/:id/supersede': {
        expectedVersion: 1,
        reason: 'Cross tenant probe',
      },
      'POST /v1/payroll/runs/:id/payout-batch': {
        expectedVersion: 1,
        fromBankAccountId: PROBE_ID,
        paidOn: '2026-11-09',
      },
      'POST /v1/payroll/runs/:id/payout-proof-files': {
        filename: 'proof.pdf',
        declaredMime: 'application/pdf',
        sizeBytes: 1024,
      },
      'POST /v1/payroll/runs/:id/payout-proofs': { documentId: PROBE_ID },
    },
  },
];
