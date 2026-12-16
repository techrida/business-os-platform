import { bsMonthRange } from '@bos/locale';

import { inBuilderTx, type CrossTenantBuilder } from '../../../testing/cross-tenant/builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/attendance/periods'],
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      const range = bsMonthRange(2070, 1);
      return inBuilderTx(ctx, scope, async (client) => {
        await client.query(
          `INSERT INTO app.attendance_periods
             (tenant_id, organization_id, period_start, period_end, bs_year, bs_month)
           VALUES ($1, $2, $3, $4, 2070, 1)
           ON CONFLICT (tenant_id, organization_id, bs_year, bs_month) DO NOTHING`,
          [scope.tenantId, scope.organizationId, range.start, range.end],
        );
        const { rows } = await client.query<{ id: string }>(
          `SELECT id FROM app.attendance_periods
            WHERE tenant_id = $1 AND organization_id = $2 AND bs_year = 2070 AND bs_month = 1`,
          [scope.tenantId, scope.organizationId],
        );
        const id = rows[0]?.id;
        if (id === undefined) throw new Error('no cross-tenant attendance period was written');
        return { id };
      });
    },
    bodies: {
      'POST /v1/attendance/periods/:id/lock': { expectedVersion: 1 },
      'POST /v1/attendance/periods/:id/reopen-request': {
        expectedVersion: 1,
        scope: 'period_and_register',
        reason: 'Cross tenant probe',
      },
    },
  },
];
