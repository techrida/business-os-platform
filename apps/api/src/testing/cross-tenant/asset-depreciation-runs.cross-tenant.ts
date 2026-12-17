// A reversed depreciation run gives the cross-tenant suite a stable detail route without reserving a period.
import { bsPeriodsOf, bsYearRange } from '@bos/locale';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/asset-depreciation-runs'],
    bodies: {
      'POST /v1/asset-depreciation-runs/:id/submit': { expectedVersion: 1 },
      'POST /v1/asset-depreciation-runs/:id/reverse': {
        expectedVersion: 1,
        reason: 'Cross-tenant route probe',
      },
    },
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      return inBuilderTx(ctx, scope, async (client) => {
        const label = '2082/83';
        const yearRange = bsYearRange(label);
        const year = await client.query<{ id: string }>(
          `INSERT INTO app.fiscal_years
             (tenant_id, organization_id, label, start_date, end_date, created_by)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (tenant_id, organization_id, label) DO UPDATE SET label = EXCLUDED.label
           RETURNING id`,
          [scope.tenantId, scope.organizationId, label, yearRange.start, yearRange.end, ctx.userA],
        );
        const fiscalYearId = year.rows[0]!.id;
        let periodId: string | undefined;
        for (const period of bsPeriodsOf(label)) {
          const existing = await client.query<{ id: string }>(
            `SELECT id FROM app.fiscal_periods
             WHERE tenant_id = $1 AND organization_id = $2 AND fiscal_year_id = $3 AND period_no = $4`,
            [scope.tenantId, scope.organizationId, fiscalYearId, period.periodNo],
          );
          if (existing.rows[0]) {
            periodId = existing.rows[0].id;
            break;
          }
          const inserted = await client.query<{ id: string }>(
            `INSERT INTO app.fiscal_periods
               (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month, name, start_date, end_date)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             RETURNING id`,
            [
              scope.tenantId,
              scope.organizationId,
              fiscalYearId,
              period.periodNo,
              period.bsYear,
              period.bsMonth,
              period.name,
              period.start,
              period.end,
            ],
          );
          periodId = inserted.rows[0]!.id;
          break;
        }
        if (!periodId) throw new Error('No fiscal period available for cross tenant asset run');
        const run = await client.query<{ id: string }>(
          `INSERT INTO app.asset_depreciation_runs
             (tenant_id, organization_id, fiscal_period_id, status, is_trial, prepared_by, posted_at)
           VALUES ($1, $2, $3, 'reversed', true, $4, now())
           RETURNING id`,
          [scope.tenantId, scope.organizationId, periodId, ctx.userA],
        );
        return { id: run.rows[0]!.id };
      });
    },
  },
];
