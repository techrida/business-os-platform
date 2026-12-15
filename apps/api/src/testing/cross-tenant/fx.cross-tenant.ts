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
          `SELECT id, end_date::text FROM app.fiscal_periods
           WHERE tenant_id = $1 AND organization_id = $2
           ORDER BY start_date LIMIT 1`,
          [scope.tenantId, scope.organizationId],
        );
        let period = existingPeriod.rows[0];
        if (!period) {
          const label = '2082/83';
          const range = bsYearRange(label);
          const existingYear = await client.query<{ id: string }>(
            `SELECT id FROM app.fiscal_years WHERE tenant_id = $1 AND organization_id = $2 AND label = $3`,
            [scope.tenantId, scope.organizationId, label],
          );
          const fiscalYearId =
            existingYear.rows[0]?.id ??
            (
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
        const rateId = randomUUID();
        await client.query(
          `INSERT INTO app.fx_rates
             (id, tenant_id, currency, rate_npr, source, rate_date, entered_by, revision)
           VALUES ($1, $2, 'USD', 130.000000, 'cross-tenant builder', '1900-01-01', $3, 1)`,
          [rateId, scope.tenantId, ctx.userA],
        );
        const runId = randomUUID();
        await client.query(
          `INSERT INTO app.fx_revaluation_runs
             (id, tenant_id, organization_id, fiscal_period_id, as_of_date, rates, status,
              prepared_by, total_gain_npr, total_loss_npr)
           VALUES ($1, $2, $3, $4, $5, '[]'::jsonb, 'draft', $6, 0, 0)`,
          [runId, scope.tenantId, scope.organizationId, period.id, period.end_date, ctx.userA],
        );
        return { rateId, runId };
      });
      return { rateId: ids.rateId, runId: ids.runId };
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
