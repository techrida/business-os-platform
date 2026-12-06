// Record builder of the cross-tenant suite for the holiday routes of the work calendar (P7 unit H09).
import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/work-calendar/holidays'],
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      const id = await inBuilderTx(ctx, scope, async (client) => {
        const calendar = await client.query<{ id: string }>(
          `INSERT INTO app.work_calendars (tenant_id, organization_id, name, is_default)
           VALUES ($1, $2, 'Company calendar', true)
           ON CONFLICT DO NOTHING RETURNING id`,
          [scope.tenantId, scope.organizationId],
        );
        const calendarId =
          calendar.rows[0]?.id ??
          (
            await client.query<{ id: string }>(
              'SELECT id FROM app.work_calendars WHERE tenant_id = $1 AND organization_id = $2 AND is_default',
              [scope.tenantId, scope.organizationId],
            )
          ).rows[0]?.id;
        await client.query(
          `INSERT INTO app.holiday_years (tenant_id, organization_id, calendar_id, bs_year)
           VALUES ($1, $2, $3, 2083) ON CONFLICT DO NOTHING`,
          [scope.tenantId, scope.organizationId, calendarId],
        );
        // The suite builds more than once: take the first free day of BS 2083 from 2026-12-08 (BS 2083 runs to April 2027).
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO app.holidays (tenant_id, organization_id, calendar_id, holiday_date, name, bs_year, created_by)
           SELECT $1, $2, $3, d::date, 'Cross tenant probe', 2083, $4
             FROM generate_series(DATE '2026-12-08', DATE '2027-04-01', interval '1 day') AS d
            WHERE NOT EXISTS (SELECT 1 FROM app.holidays h
                               WHERE h.tenant_id = $1 AND h.calendar_id = $3 AND h.holiday_date = d::date AND h.audience = 'all')
            ORDER BY d LIMIT 1
           RETURNING id`,
          [scope.tenantId, scope.organizationId, calendarId, ctx.userA],
        );
        return rows[0]?.id;
      });
      if (id === undefined) throw new Error('no holiday was written');
      return { id };
    },
    bodies: {
      'PATCH /v1/work-calendar/holidays/:id': {
        expectedVersion: 1,
        holiday: { name: 'Cross tenant probe' },
      },
    },
  },
];
