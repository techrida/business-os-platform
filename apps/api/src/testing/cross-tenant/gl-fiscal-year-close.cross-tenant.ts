import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/gl/fiscal-years'],
    controlRoute: 'POST /v1/gl/fiscal-years/:id/close',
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
        const { rows } = await client.query<{ id: string }>(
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
        const id = rows[0]?.id;
        if (id === undefined) throw new Error('no fiscal year was written');
        return { id };
      });
    },
    bodies: { 'POST /v1/gl/fiscal-years/:id/close': { expectedVersion: 1 } },
  },
];
