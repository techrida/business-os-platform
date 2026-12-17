// Record builders of the cross-tenant suite for the webhook routes (X-S04): a live subscription of tenant A
// (PATCH, DELETE, test and deliveries on `:id`, all in the `/v1/webhooks` family) and one dead delivery for replay
// (`/v1/webhooks/deliveries/:id`). Both families have automatic control routes (no outbound call): `GET /v1/webhooks/:id/deliveries`
// for `/v1/webhooks` and `POST /v1/webhooks/deliveries/:id/replay` (the only route) for `/v1/webhooks/deliveries`.
import { randomUUID } from 'node:crypto';

import { inBuilderTx, type CrossTenantBuilder, type CrossTenantContext } from './builder';

const scopeOf = (ctx: CrossTenantContext) => ({
  tenantId: ctx.tenantA.tenantId,
  organizationId: ctx.tenantA.organizationId,
});

async function insertSubscription(
  client: import('pg').PoolClient,
  ctx: CrossTenantContext,
): Promise<string> {
  const scope = scopeOf(ctx);
  const row = await client.query<{ id: string }>(
    `INSERT INTO app.webhook_subscriptions
       (tenant_id, organization_id, name, url, secret_ciphertext, event_types, status, created_by)
     VALUES ($1, $2, $3, 'https://cross-tenant.example/hooks', '\\x00'::bytea, $4::text[], 'active', $5)
     RETURNING id`,
    [
      scope.tenantId,
      scope.organizationId,
      'Cross tenant probe ' + randomUUID(),
      '{approval.decided}',
      ctx.userA,
    ],
  );
  const id = row.rows[0]?.id;
  if (id === undefined) throw new Error('no webhook subscription was written');
  return id;
}

async function insertEvent(
  client: import('pg').PoolClient,
  scope: { tenantId: string; organizationId: string },
): Promise<string> {
  const row = await client.query<{ id: string }>(
    `INSERT INTO app.domain_events
       (tenant_id, organization_id, type, type_version, entity_type, entity_id, payload,
        actor_kind, actor_id, correlation_id)
     VALUES ($1, $2, 'approval.decided', 1, 'approval_request', $3, '{}', 'system',
        'system:cross-tenant-builder', 'cross-tenant-webhook')
     RETURNING id`,
    [scope.tenantId, scope.organizationId, randomUUID()],
  );
  const id = row.rows[0]?.id;
  if (id === undefined) throw new Error('no domain event was written');
  return id;
}

export const crossTenantBuilders: readonly CrossTenantBuilder[] = [
  {
    families: ['/v1/webhooks'],
    build: async (ctx) =>
      inBuilderTx(ctx, scopeOf(ctx), async (client) => ({
        id: await insertSubscription(client, ctx),
      })),
    bodies: {
      'PATCH /v1/webhooks/:id': { version: 1, status: 'paused' },
    },
  },
  {
    families: ['/v1/webhooks/deliveries'],
    build: async (ctx) => {
      const scope = scopeOf(ctx);
      return inBuilderTx(ctx, scope, async (client) => {
        const subscriptionId = await insertSubscription(client, ctx);
        const eventId = await insertEvent(client, scope);
        const row = await client.query<{ id: string }>(
          `INSERT INTO app.webhook_deliveries
             (tenant_id, organization_id, subscription_id, event_id, replay_seq, status)
           VALUES ($1, $2, $3, $4, 0, 'dead')
           RETURNING id`,
          [scope.tenantId, scope.organizationId, subscriptionId, eventId],
        );
        const id = row.rows[0]?.id;
        if (id === undefined) throw new Error('no webhook delivery was written');
        return { id };
      });
    },
  },
];
