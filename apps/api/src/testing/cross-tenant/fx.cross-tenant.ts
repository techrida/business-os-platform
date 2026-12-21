// Record builders for the tenant-level FX rate correction and entity-level revaluation routes.
import { randomUUID } from 'node:crypto';

import { bsPeriodsOf, bsYearRange } from '@bos/locale';

import type { CrossTenantBuilder } from './builder';
import { inBuilderTx } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/admin/fx-rates', '/v1/fx/revaluations'],
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      const ids = await inBuilderTx(ctx, scope, async (client) => {
        const existingPeriod = await client.query<{ id: string; end_date: string }>(
          `SELECT fp.id, fp.end_date::text FROM app.fiscal_periods fp
           LEFT JOIN app.fx_revaluation_runs fr
             ON fr.tenant_id = fp.tenant_id AND fr.organization_id = fp.organization_id
            AND fr.fiscal_period_id = fp.id AND fr.status = 'draft'
           WHERE fp.tenant_id = $1 AND fp.organization_id = $2 AND fr.id IS NULL
           ORDER BY fp.start_date LIMIT 1`,
          [scope.tenantId, scope.organizationId],
        );
        let period = existingPeriod.rows[0];
        if (!period) {
          const yearNumber = await client.query<{ year: number }>(
            `SELECT COALESCE(MAX(SUBSTRING(label FROM 1 FOR 4)::integer), 2082) + 1 AS year
             FROM app.fiscal_years WHERE tenant_id = $1 AND organization_id = $2`,
            [scope.tenantId, scope.organizationId],
          );
          const nextYear = yearNumber.rows[0]!.year;
          const label = `${nextYear}/${String((nextYear + 1) % 100).padStart(2, '0')}`;
          const range = bsYearRange(label);
          const fiscalYearId = (
            await client.query<{ id: string }>(
              `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date, created_by)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
              [scope.tenantId, scope.organizationId, label, range.start, range.end, ctx.userA],
            )
          ).rows[0]!.id;
          for (const fiscalPeriod of bsPeriodsOf(label)) {
            const inserted = await client.query<{ id: string; end_date: string }>(
              `INSERT INTO app.fiscal_periods
                 (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id, end_date::text`,
              [
                scope.tenantId,
                scope.organizationId,
                fiscalYearId,
                fiscalPeriod.periodNo,
                fiscalPeriod.bsYear,
                fiscalPeriod.bsMonth,
                fiscalPeriod.name,
                fiscalPeriod.start,
                fiscalPeriod.end,
              ],
            );
            if (period === undefined) period = inserted.rows[0];
          }
        }
        if (!period) throw new Error('FX cross-tenant builder could not create a fiscal period');
        // One UUID can safely identify rows in the two different tables; the builder uses `:id` for each route.
        const id = randomUUID();
        const nextRateDate = await client.query<{ rate_date: string }>(
          `SELECT (COALESCE(MAX(rate_date), CURRENT_DATE - 1) + 1)::text AS rate_date
           FROM app.fx_rates WHERE tenant_id = $1 AND currency = 'USD'`,
          [scope.tenantId],
        );
        await client.query(
          `INSERT INTO app.fx_rates
             (id, tenant_id, currency, rate_npr, source, rate_date, entered_by, revision)
           VALUES ($1, $2, 'USD', 130.000000, 'cross-tenant builder', $3, $4, 1)`,
          [id, scope.tenantId, nextRateDate.rows[0]!.rate_date, ctx.userA],
        );
        await client.query(
          `INSERT INTO app.fx_revaluation_runs
             (id, tenant_id, organization_id, fiscal_period_id, as_of_date, rates, status,
              prepared_by, total_gain_npr, total_loss_npr)
           VALUES ($1, $2, $3, $4, $5, '[]'::jsonb, 'draft', $6, 0, 0)`,
          [id, scope.tenantId, scope.organizationId, period.id, period.end_date, ctx.userA],
        );
        return { id };
      });
      return ids;
    },
    bodies: {
      'POST /v1/admin/fx-rates/:id/correct': {
        newRateNpr: '131.25',
        reason: 'Cross-tenant route probe',
      },
      'POST /v1/fx/revaluations/:id/submit': { expectedVersion: 1 },
    },
  },
];
