// Record builder of the cross-tenant suite for the warehouse routes (unit S21).
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder } from '../../../testing/cross-tenant/builder';

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/inventory/warehouses', '/v1/inventory/warehouses/:id/locations'],
    build: (ctx) =>
      inBuilderTx(ctx, ctx.tenantA, async (client) => {
        const scope = [ctx.tenantA.tenantId, ctx.tenantA.organizationId];
        // The suite builds more than once in tenant A, and the code is unique per entity.
        const code = `XT${randomUUID().slice(0, 8).toUpperCase()}`;
        const warehouse = await client.query<{ id: string }>(
          `INSERT INTO app.warehouses (tenant_id, organization_id, code, name)
           VALUES ($1, $2, $3, 'Cross tenant') RETURNING id`,
          [...scope, code],
        );
        const id = warehouse.rows[0]!.id;
        const location = await client.query<{ id: string }>(
          `INSERT INTO app.warehouse_locations (tenant_id, organization_id, warehouse_id, code, name, kind)
           VALUES ($1, $2, $3, 'XT1', 'Cross tenant', 'storage') RETURNING id`,
          [...scope, id],
        );
        return { id, locationId: location.rows[0]!.id };
      }),
    bodies: {
      'PATCH /v1/inventory/warehouses/:id': { name: 'Probe', expectedVersion: 1 },
      'POST /v1/inventory/warehouses/:id/retire': { expectedVersion: 1 },
      'POST /v1/inventory/warehouses/:id/locations': { code: 'P1', name: 'Probe' },
      'PATCH /v1/inventory/warehouses/:id/locations/:locationId': {
        name: 'Probe',
        expectedVersion: 1,
      },
    },
  },
];
