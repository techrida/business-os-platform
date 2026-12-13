// Record builders of the cross-tenant suite for the attendance device, mapping and import routes (P7 unit H17). Every
// record (serial, employee number, device user id, batch, error) is new per build, so repeated builds never collide on
// the tenant-wide unique keys. The bodies are valid for the own-tenant control call: a device edit, a mapping edit, a
// previewed batch read and an import-error decision.
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder, type CrossTenantContext } from './builder';

/** One active device of tenant A, with a serial no other build uses. */
async function buildDevice(ctx: CrossTenantContext): Promise<string> {
  const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
  const id = await inBuilderTx(ctx, scope, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.attendance_devices (tenant_id, organization_id, name, serial_no, created_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        `Cross tenant device ${randomUUID()}`,
        `CT-${randomUUID()}`,
        ctx.userA,
      ],
    );
    return rows[0]?.id;
  });
  if (id === undefined) throw new Error('no attendance device was written');
  return id;
}

/** One active employee of tenant A, with an employee number no other build uses. */
async function buildEmployee(ctx: CrossTenantContext): Promise<string> {
  const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
  const id = await inBuilderTx(ctx, scope, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.employees (tenant_id, organization_id, employee_no, legal_name, status, created_by)
       VALUES ($1, $2, $3, $4, 'active', $5) RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        `CT-${randomUUID()}`,
        'Cross tenant employee',
        ctx.userA,
      ],
    );
    return rows[0]?.id;
  });
  if (id === undefined) throw new Error('no employee was written');
  return id;
}

/** One previewed file-import batch of tenant A, addressed by every import route. */
async function buildBatch(ctx: CrossTenantContext, deviceId: string): Promise<string> {
  const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
  const id = await inBuilderTx(ctx, scope, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.attendance_import_batches (tenant_id, organization_id, device_id, file_name, format,
         rows_total, imported_by)
       VALUES ($1, $2, $3, $4, 'zk_attlog', 1, $5) RETURNING id`,
      [
        scope.tenantId,
        scope.organizationId,
        deviceId,
        `cross-tenant-${randomUUID()}.dat`,
        ctx.userA,
      ],
    );
    return rows[0]?.id;
  });
  if (id === undefined) throw new Error('no attendance import batch was written');
  return id;
}

/** One open import error of tenant A for `batchId`. */
async function buildOpenError(ctx: CrossTenantContext, batchId: string): Promise<string> {
  const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
  const id = await inBuilderTx(ctx, scope, async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO app.attendance_import_errors (tenant_id, organization_id, batch_id, line_no, raw_line, error_code)
       VALUES ($1, $2, $3, 1, $4, 'bad_format') RETURNING id`,
      [scope.tenantId, scope.organizationId, batchId, 'cross tenant probe'],
    );
    return rows[0]?.id;
  });
  if (id === undefined) throw new Error('no attendance import error was written');
  return id;
}

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/attendance/devices'],
    build: async (ctx) => ({ id: await buildDevice(ctx) }),
    bodies: {
      'PATCH /v1/attendance/devices/:id': {
        expectedVersion: 1,
        device: { location: 'Cross tenant probe' },
      },
    },
  },
  {
    families: ['/v1/attendance/device-users'],
    build: async (ctx) => {
      const deviceId = await buildDevice(ctx);
      const employeeId = await buildEmployee(ctx);
      const scope = { tenantId: ctx.tenantA.tenantId, organizationId: ctx.tenantA.organizationId };
      const id = await inBuilderTx(ctx, scope, async (client) => {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO app.attendance_device_users (tenant_id, organization_id, device_id, device_user_id,
             employee_id, effective_from, effective_to, created_by)
           VALUES ($1, $2, $3, $4, $5, DATE '2000-01-01', NULL, $6) RETURNING id`,
          [
            scope.tenantId,
            scope.organizationId,
            deviceId,
            `CT-${randomUUID()}`,
            employeeId,
            ctx.userA,
          ],
        );
        return rows[0]?.id;
      });
      if (id === undefined) throw new Error('no attendance device user was written');
      return { id };
    },
    bodies: {
      'PATCH /v1/attendance/device-users/:id': {
        expectedVersion: 1,
        mapping: { effectiveTo: '2000-01-02' },
      },
    },
  },
  {
    families: ['/v1/attendance/imports'],
    build: async (ctx) => ({ id: await buildBatch(ctx, await buildDevice(ctx)) }),
    bodies: {
      'POST /v1/attendance/imports/:id/commit': { expectedVersion: 1 },
      'POST /v1/attendance/imports/:id/discard': { expectedVersion: 1 },
    },
  },
  {
    families: ['/v1/attendance/import-errors'],
    build: async (ctx) => ({
      id: await buildOpenError(ctx, await buildBatch(ctx, await buildDevice(ctx))),
    }),
    bodies: {
      'POST /v1/attendance/import-errors/:id/resolve': {
        expectedVersion: 1,
        note: 'Cross tenant probe',
      },
      'POST /v1/attendance/import-errors/:id/ignore': {
        expectedVersion: 1,
        note: 'Cross tenant probe',
      },
    },
  },
];
