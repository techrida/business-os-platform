import { inBuilderTx, type CrossTenantBuilder } from './builder';

const ITEM_KEY = 'inventory';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/gl/periods/:id/checklist/items'],
    controlRoute: 'POST /v1/gl/periods/:id/checklist/items/:key/waive',
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      return inBuilderTx(ctx, scope, async (client) => {
        const yearSeed = await client.query<{ year: number; start_date: string }>(
          `SELECT COALESCE(MAX(SUBSTRING(label FROM 1 FOR 4)::integer), 2999) + 1 AS year,
                  COALESCE(MAX(end_date) + 1, DATE '2200-01-01')::text AS start_date
           FROM app.fiscal_years WHERE tenant_id = $1 AND organization_id = $2`,
          [scope.tenantId, scope.organizationId],
        );
        const { year, start_date: startDate } = yearSeed.rows[0]!;
        const month = 1;
        const fiscalYear = await client.query<{ id: string }>(
          `INSERT INTO app.fiscal_years
             (tenant_id, organization_id, label, start_date, end_date, created_by)
           VALUES ($1, $2, $3, $4::date, $4::date + 364, $5)
           RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            `${year}/${String((year + 1) % 100).padStart(2, '0')}`,
            startDate,
            ctx.userA,
          ],
        );
        const fiscalYearId = fiscalYear.rows[0]?.id;
        if (fiscalYearId === undefined) throw new Error('no checklist fiscal year was written');
        const period = await client.query<{ id: string }>(
          `INSERT INTO app.fiscal_periods
             (tenant_id, organization_id, fiscal_year_id, period_no, bs_year, bs_month,
              name, start_date, end_date, status, soft_closed_at, soft_closed_by)
           VALUES ($1, $2, $3, 1, $4, $5, $6, $7::date + 1, $7::date + 30, 'soft_closed', now(), $8)
           RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            fiscalYearId,
            year,
            month,
            `Cross tenant period ${year}`,
            startDate,
            ctx.userA,
          ],
        );
        const id = period.rows[0]?.id;
        if (id === undefined) throw new Error('no checklist period was written');
        return { id, key: ITEM_KEY };
      });
    },
    bodies: {
      [`POST /v1/gl/periods/:id/checklist/items/:key/sign`]: { expectedVersion: 1 },
      [`POST /v1/gl/periods/:id/checklist/items/:key/waive`]: {
        expectedVersion: 1,
        note: 'Cross-tenant checklist probe',
      },
    },
  },
];
