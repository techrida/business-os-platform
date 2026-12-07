// Record builders of the cross-tenant suite for the shift and shift-assignment routes (P7 unit H19).
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder, type CrossTenantContext } from './builder';

/** One active shift of tenant A, with a name no other build uses. */
async function buildShift(ctx: CrossTenantContext): Promise<string> {
  const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
  const id = await inBuilderTx(ctx, scope, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.shifts (tenant_id, organization_id, name, start_time, end_time, crosses_midnight,
         full_day_minutes, half_day_minutes, created_by)
       VALUES ($1, $2, $3, '09:00', '17:00', false, 450, 225, $4) RETURNING id`,
      [scope.tenantId, scope.organizationId, `Cross tenant ${randomUUID()}`, ctx.userA],
    );
    return rows[0]?.id;
  });
  if (id === undefined) throw new Error('no shift was written');
  return id;
}

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/attendance/shifts'],
    build: async (ctx) => ({ id: await buildShift(ctx) }),
    bodies: {
      'PATCH /v1/attendance/shifts/:id': {
        expectedVersion: 1,
        shift: { name: 'Cross tenant probe' },
      },
    },
  },
  {
    families: ['/v1/attendance/shift-assignments'],
    build: async (ctx) => {
      const shiftId = await buildShift(ctx);
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      const id = await inBuilderTx(ctx, scope, async (client) => {
        // A one-day entity default on a random far-off day: the suite builds more than once.
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO app.shift_assignments (tenant_id, organization_id, employee_id, shift_id, weekdays,
             effective_from, effective_to, created_by)
           SELECT $1, $2, NULL, $3, ARRAY[1,2,3,4,5,6,7]::smallint[], d, d, $4
             FROM (SELECT (DATE '2100-01-01' + (floor(random() * 20000))::int) AS d) AS pick
           RETURNING id`,
          [scope.tenantId, scope.organizationId, shiftId, ctx.userA],
        );
        return rows[0]?.id;
      });
      if (id === undefined) throw new Error('no shift assignment was written');
      return { id };
    },
    bodies: {
      'PATCH /v1/attendance/shift-assignments/:id': {
        expectedVersion: 1,
        assignment: { weekdays: [1, 2] },
      },
    },
  },
];
