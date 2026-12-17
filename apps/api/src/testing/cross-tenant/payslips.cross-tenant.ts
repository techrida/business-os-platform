// Record builder of the cross-tenant suite for the payslip file route (P7 unit F31). Tenant A's Founder is the
// employee of a published payslip whose rendered PDF is clean in the temp FILES_ROOT of the e2e run, so tenant A's
// control call reaches the file and tenant B's Founder gets 404. Every build gets its own run, payslip, document
// and file; the Founder's employee row is reused when one exists (one live employee per user and entity).
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

const PDF = Buffer.from('%PDF-1.4\n% cross-tenant payslip fixture\n');

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/me/payslips'],
    controlRoute: 'GET /v1/me/payslips/:id/document',
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      const filesRoot = ctx.filesRoot;
      if (filesRoot === undefined)
        throw new Error('cross-tenant payslip builder: filesRoot is not set');
      return inBuilderTx(ctx, scope, async (client) => {
        const suffix = randomUUID().slice(0, 8);
        const existing = await client.query<{ id: string }>(
          `SELECT id FROM app.employees
            WHERE tenant_id = $1 AND organization_id = $2 AND user_id = $3 AND status <> 'exited'
            LIMIT 1`,
          [scope.tenantId, scope.organizationId, ctx.userA],
        );
        let employeeId = existing.rows[0]?.id;
        if (employeeId === undefined) {
          const employee = await client.query<{ id: string }>(
            `INSERT INTO app.employees
               (tenant_id, organization_id, employee_no, legal_name, user_id, status,
                employment_type, join_date, record_complete, created_by)
             VALUES ($1, $2, $3, 'Cross tenant payslip employee', $4, 'active',
                     'permanent', '2025-07-17', true, $4)
             RETURNING id`,
            [scope.tenantId, scope.organizationId, `XT-PS-${suffix}`, ctx.userA],
          );
          employeeId = employee.rows[0]?.id;
        }
        if (employeeId === undefined) throw new Error('no employee was written');

        const fiscalYearSeed = await client.query<{ year: number; start_date: string }>(
          `SELECT COALESCE(MAX(SUBSTRING(label FROM 1 FOR 4)::integer), 2999) + 1 AS year,
                  COALESCE(MAX(end_date) + 1, DATE '2200-01-01')::text AS start_date
           FROM app.fiscal_years WHERE tenant_id = $1 AND organization_id = $2`,
          [scope.tenantId, scope.organizationId],
        );
        const fiscalYear = fiscalYearSeed.rows[0]!;
        const fy = await client.query<{ id: string }>(
          `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
           VALUES ($1, $2, $3, $4::date, $4::date + 365)
           RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            `${fiscalYear.year}/${String((fiscalYear.year + 1) % 100).padStart(2, '0')}`,
            fiscalYear.start_date,
          ],
        );
        const fp = await client.query<{ id: string }>(
          `INSERT INTO app.fiscal_periods
             (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
           VALUES ($1, $2, $3, 1, 2083, 1, $4, $5::date + 1, $5::date + 31)
           RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            fy.rows[0]!.id,
            `XT payslip period ${suffix}`,
            fiscalYear.start_date,
          ],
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
        const run = await client.query<{ id: string }>(
          `INSERT INTO app.payroll_runs
             (tenant_id, organization_id, fiscal_period_id, run_version, kind, is_trial,
              input_register_id, input_register_version, status, prepared_by, locked_at, version)
           VALUES ($1, $2, $3, 1, 'regular', false, $4, 1, 'locked', $5, now(), 1) RETURNING id`,
          [scope.tenantId, scope.organizationId, fp.rows[0]!.id, reg.rows[0]!.id, ctx.userA],
        );
        const runId = run.rows[0]!.id;
        const payslip = await client.query<{ id: string }>(
          `INSERT INTO app.payslips
             (tenant_id, organization_id, run_id, employee_id, gross, deductions, net, status,
              published_at, published_by)
           VALUES ($1, $2, $3, $4, 100.00, 0.00, 100.00, 'published', now(), $5) RETURNING id`,
          [scope.tenantId, scope.organizationId, runId, employeeId, ctx.userA],
        );
        const payslipId = payslip.rows[0]!.id;

        const documentId = randomUUID();
        const versionId = randomUUID();
        await client.query(
          `INSERT INTO app.documents (id, tenant_id, organization_id, owner_type, owner_id, created_by)
           VALUES ($1, $2, $3, 'payslip', $4, $5)`,
          [documentId, scope.tenantId, scope.organizationId, payslipId, ctx.userA],
        );
        await client.query(
          `INSERT INTO app.document_versions
             (id, tenant_id, organization_id, document_id, version, filename, declared_mime, detected_mime,
              size_bytes, storage_key, status, scan_engine, scanned_at, uploaded_by)
           VALUES ($1, $2, $3, $4, 1, 'payslip.pdf', 'application/pdf', 'application/pdf',
                   $5, $6, 'clean', 'generated', now(), $7)`,
          [
            versionId,
            scope.tenantId,
            scope.organizationId,
            documentId,
            PDF.length,
            `${scope.tenantId}/${versionId}`,
            ctx.userA,
          ],
        );
        await client.query(`UPDATE app.documents SET current_version_id = $1 WHERE id = $2`, [
          versionId,
          documentId,
        ]);
        await client.query('UPDATE app.payslips SET document_id = $1 WHERE id = $2', [
          documentId,
          payslipId,
        ]);
        const dir = join(filesRoot, 'clean', scope.tenantId);
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, versionId), PDF);
        return { id: payslipId };
      });
    },
  },
];
