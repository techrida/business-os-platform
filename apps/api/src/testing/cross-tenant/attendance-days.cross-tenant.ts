import { randomUUID } from 'node:crypto';

import { createStaffUser } from '@bos/db';

import { inBuilderTx, type CrossTenantBuilder } from './builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/attendance/days'],
    build: async (ctx) => {
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      const { userId } = await createStaffUser(ctx.ownerPool, {
        ...scope,
        idpOrgId: ctx.tenantA.idpOrgId,
      });
      return inBuilderTx(ctx, scope, async (client) => {
        const employee = await client.query<{ id: string }>(
          `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, user_id)
           VALUES ($1, $2, $3, 'Cross tenant attendance', $4) RETURNING id`,
          [scope.tenantId, scope.organizationId, 'XTA-' + randomUUID(), userId],
        );
        const employeeId = employee.rows[0]?.id;
        if (employeeId === undefined) throw new Error('no attendance employee was written');
        await client.query(
          `INSERT INTO app.attendance_days (tenant_id, organization_id, employee_id, work_date, day_kind, status)
           VALUES ($1, $2, $3, '2026-12-07', 'workday', 'absent')`,
          [scope.tenantId, scope.organizationId, employeeId],
        );
        return { employeeId };
      });
    },
    queries: { 'GET /v1/attendance/days/:employeeId': { date: '2026-12-07' } },
  },
];
