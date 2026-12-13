// Record builder of the cross-tenant suite for the fiscal periods routes (P7 unit F05): a live entity with one
// fiscal year (12 open periods) of tenant A so all four /v1/gl/periods/:id/* routes address a real record.
import { createStaffUser } from '@bos/db';
import { bsPeriodsOf, bsYearRange } from '@bos/locale';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/gl/periods'],
    controlRoute: 'POST /v1/gl/periods/:id/soft-close',
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      // Switching entity books to 'live' puts chart edits through gl_config_change (finance approver required).
      const alreadyPrepared = await ctx.ownerPool.query(
        `SELECT 1 FROM app.fiscal_periods
         WHERE tenant_id = $1 AND organization_id = $2
         LIMIT 1`,
        [scope.tenantId, scope.organizationId],
      );
      if (alreadyPrepared.rowCount === 0) {
        await createStaffUser(ctx.ownerPool, {
          ...scope,
          idpOrgId: ctx.tenantA.idpOrgId,
          roleKeys: ['finance'],
        });
      }
      return inBuilderTx(ctx, scope, async (client) => {
        await client.query(
          `INSERT INTO app.gl_books (tenant_id, organization_id, state, opened_at, opened_by)
           VALUES ($1, $2, 'live', now(), $3)
           ON CONFLICT (tenant_id, organization_id) DO UPDATE
             SET state = 'live',
                 opened_at = COALESCE(app.gl_books.opened_at, now()),
                 opened_by = COALESCE(app.gl_books.opened_by, $3)`,
          [scope.tenantId, scope.organizationId, ctx.userA],
        );
        const existing = await client.query<{ id: string }>(
          `SELECT id FROM app.fiscal_periods
           WHERE tenant_id = $1 AND organization_id = $2 AND status = 'open' AND version = 1
           ORDER BY period_no LIMIT 1`,
          [scope.tenantId, scope.organizationId],
        );
        if (existing.rows[0] !== undefined) return { id: existing.rows[0].id };

        const label = '2082/83';
        const range = bsYearRange(label);
        const year = await client.query<{ id: string }>(
          `INSERT INTO app.fiscal_years (tenant_id, organization_id, label, start_date, end_date, created_by)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, label, range.start, range.end, ctx.userA],
        );
        const fiscalYearId = year.rows[0]!.id;
        let firstId = '';
        for (const period of bsPeriodsOf(label)) {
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
          if (firstId === '') firstId = inserted.rows[0]!.id;
        }
        return { id: firstId };
      });
    },
    bodies: {
      'POST /v1/gl/periods/:id/soft-close': { expectedVersion: 1 },
      'POST /v1/gl/periods/:id/reopen': { expectedVersion: 1, reason: 'Cross tenant probe' },
      'POST /v1/gl/periods/:id/hard-close': { expectedVersion: 1 },
      'POST /v1/gl/periods/:id/reopen-request': {
        expectedVersion: 1,
        reason: 'Cross tenant probe',
      },
    },
  },
];
