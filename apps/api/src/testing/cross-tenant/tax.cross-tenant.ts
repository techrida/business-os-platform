// Record builder of the cross-tenant suite for the VAT return and tax proof routes (P7 unit F21).
import { randomUUID } from 'node:crypto';

import type { CrossTenantBuilder } from './builder';
import { inBuilderTx } from './builder';

const ZERO_FIGURES = {
  salesTaxableNpr: '0.00',
  salesExemptNpr: '0.00',
  salesExportNpr: '0.00',
  outputVatNpr: '0.00',
  purchasesTaxableNpr: '0.00',
  purchasesExemptNpr: '0.00',
  importsTaxableNpr: '0.00',
  inputVatNpr: '0.00',
  creditNotesVatNpr: '0.00',
  debitNotesVatNpr: '0.00',
  broughtForwardNpr: '0.00',
  netPayableNpr: '0.00',
  carryForwardNpr: '0.00',
};

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/tax/returns', '/v1/tax/proof-files/:docId/versions'],
    controlRoute: 'GET /v1/tax/returns/:id',
    build: async (ctx) =>
      inBuilderTx(ctx, ctx.tenantA, async (client) => {
        const yearNumber = await client.query<{ year: number; start_date: string }>(
          `SELECT COALESCE(MAX(SUBSTRING(label FROM 1 FOR 4)::integer), 2083) + 1 AS year,
                  COALESCE(MAX(end_date) + 1, DATE '2026-07-17')::text AS start_date
           FROM app.fiscal_years WHERE tenant_id = $1 AND organization_id = $2`,
          [ctx.tenantA.tenantId, ctx.tenantA.organizationId],
        );
        const nextYear = yearNumber.rows[0]!.year;
        const yearLabel = `${nextYear}/${String((nextYear + 1) % 100).padStart(2, '0')}`;
        const year = await client.query<{ id: string }>(
          `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date)
           VALUES ($1, $2, $3, $4::date, $4::date + 364) RETURNING id`,
          [
            ctx.tenantA.tenantId,
            ctx.tenantA.organizationId,
            yearLabel,
            yearNumber.rows[0]!.start_date,
          ],
        );
        const period = await client.query<{ id: string }>(
          `INSERT INTO app.fiscal_periods
             (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
           VALUES ($1, $2, $3, 4, 2083, 7, 'Kartik 2083', $4::date + 90, $4::date + 119) RETURNING id`,
          [
            ctx.tenantA.tenantId,
            ctx.tenantA.organizationId,
            year.rows[0]!.id,
            yearNumber.rows[0]!.start_date,
          ],
        );
        const taxReturn = await client.query<{ id: string }>(
          `INSERT INTO app.tax_returns (tenant_id, organization_id, kind, fiscal_period_id, status, figures)
           VALUES ($1, $2, 'vat', $3, 'draft', $4::jsonb) RETURNING id`,
          [
            ctx.tenantA.tenantId,
            ctx.tenantA.organizationId,
            period.rows[0]!.id,
            JSON.stringify(ZERO_FIGURES),
          ],
        );
        const id = taxReturn.rows[0]!.id;
        const doc = await client.query<{ id: string }>(
          `INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
           VALUES ($1, $2, 'tax_return', $3) RETURNING id`,
          [ctx.tenantA.tenantId, ctx.tenantA.organizationId, id],
        );
        const docId = doc.rows[0]!.id;
        const version = await client.query<{ id: string }>(
          `INSERT INTO app.document_versions
             (tenant_id, organization_id, document_id, version, filename, declared_mime, size_bytes,
              storage_key, status)
           VALUES ($1, $2, $3, 1, 'proof.pdf', 'application/pdf', 1024, $4, 'clean') RETURNING id`,
          [
            ctx.tenantA.tenantId,
            ctx.tenantA.organizationId,
            docId,
            `${ctx.tenantA.tenantId}/${randomUUID()}`,
          ],
        );
        return { id, docId, verId: version.rows[0]!.id };
      }),
    bodies: {
      'POST /v1/tax/returns/:id/prepare': { expectedVersion: 1 },
      'POST /v1/tax/returns/:id/amend': { expectedVersion: 1, reason: 'Cross tenant probe' },
    },
    body: (key, params) => {
      if (key === 'POST /v1/tax/returns/:id/file') {
        return {
          expectedVersion: 1,
          filedOn: '2026-11-20',
          filingReference: 'CROSS-TENANT-1',
          proofDocumentId: params.docId,
        };
      }
      return undefined;
    },
  },
];
