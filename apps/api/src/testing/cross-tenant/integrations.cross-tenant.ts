// Record builders of the cross-tenant suite for the parameterised staff routes of the integrations frame (X-S06):
// a connection of tenant A (PATCH, test and calls routes, `:id` is the connection) and a dead call on its own
// connection (retry route, `:id` is the call). The inbound @Public route is filtered in cross-tenant.e2e.test.ts.
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder, type CrossTenantContext } from './builder';

const scopeOf = (ctx: CrossTenantContext) => ({
  tenantId: ctx.tenantA.tenantId,
  organizationId: ctx.tenantA.organizationId,
});

/** A fresh connection per build: the name is unique per (tenant, organization, adapter). */
async function insertConnection(
  client: import('pg').PoolClient,
  ctx: CrossTenantContext,
): Promise<string> {
  const scope = scopeOf(ctx);
  const row = await client.query<{ id: string }>(
    `INSERT INTO app.integration_connections (tenant_id, organization_id, adapter_key, name, status, created_by)
     VALUES ($1, $2, 'echo', $3, 'active', $4)
     RETURNING id`,
    [scope.tenantId, scope.organizationId, 'Cross tenant probe ' + randomUUID(), ctx.userA],
  );
  const id = row.rows[0]?.id;
  if (id === undefined) throw new Error('no integration connection was written');
  return id;
}

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/integrations/connections'],
    build: async (ctx) =>
      inBuilderTx(ctx, scopeOf(ctx), async (client) => ({
        id: await insertConnection(client, ctx),
      })),
    bodies: {
      'PATCH /v1/integrations/connections/:id': { version: 1, config: {} },
    },
  },
  {
    families: ['/v1/integrations/calls'],
    build: async (ctx) => {
      const scope = scopeOf(ctx);
      return inBuilderTx(ctx, scope, async (client) => {
        const connectionId = await insertConnection(client, ctx);
        // A dead call, so tenant A's retry on the control route succeeds.
        const row = await client.query<{ id: string }>(
          `INSERT INTO app.integration_calls
             (tenant_id, organization_id, connection_id, direction, operation, idempotency_key, status, attempts, error, finished_at)
           VALUES ($1, $2, $3, 'out', 'echo', $4, 'dead', 5, 'Cross tenant probe', now())
           RETURNING id`,
          [scope.tenantId, scope.organizationId, connectionId, 'xt-' + randomUUID()],
        );
        const id = row.rows[0]?.id;
        if (id === undefined) throw new Error('no integration call was written');
        return { id };
      });
    },
  },
];
