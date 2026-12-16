import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from '../../../testing/cross-tenant/builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/attendance/corrections'],
    build: async (ctx) => {
      const scope = {
        tenantId: ctx.tenantA.tenantId,
        organizationId: ctx.tenantA.organizationId,
      };
      return inBuilderTx(ctx, scope, async (client) => {
        const employee = await client.query<{ id: string }>(
          `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, user_id)
           VALUES ($1, $2, $3, 'Cross tenant probe', NULL)
           RETURNING id`,
          [scope.tenantId, scope.organizationId, `XT-${randomUUID().slice(0, 8)}`],
        );
        const employeeId = employee.rows[0]?.id;
        if (employeeId === undefined) throw new Error('no cross-tenant employee was written');
        const correction = await client.query<{ id: string }>(
          `INSERT INTO app.attendance_corrections
             (tenant_id, organization_id, number, employee_id, work_date, kind, requested_in, reason, filed_by)
           VALUES ($1, $2, $3, $4, '2026-01-05', 'missed_punch',
                   '2026-01-05T09:15:00+05:45', 'Cross tenant probe', $5)
           RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            `XT-ATC-${randomUUID().slice(0, 8)}`,
            employeeId,
            ctx.userA,
          ],
        );
        const id = correction.rows[0]?.id;
        if (id === undefined) throw new Error('no cross-tenant correction was written');
        return { id };
      });
    },
    bodies: {
      'PATCH /v1/attendance/corrections/:id': {
        expectedVersion: 1,
        correction: {
          workDate: '2026-01-05',
          kind: 'missed_punch',
          requestedIn: '2026-01-05T09:15:00+05:45',
          reason: 'Cross tenant probe',
        },
      },
      'POST /v1/attendance/corrections/:id/submit': { expectedVersion: 1 },
      'POST /v1/attendance/corrections/:id/cancel': { expectedVersion: 1 },
    },
  },
];
