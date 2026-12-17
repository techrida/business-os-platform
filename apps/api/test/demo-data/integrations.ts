import { randomBytes } from 'node:crypto';

import type { CoreConfig } from '../../src/platform/config/config';
import { IntegrationSecrets } from '../../src/platform/integrations/integration-secrets';
import { summarize } from '../../src/platform/integrations/integrations.rules';
import { WebhookSecretBox, newWebhookSecret } from '../../src/platform/webhooks/webhooks.secret';
import { DemoDataError, demoId, demoTx, type DemoTarget, type Pool } from './target';

export async function seedDemoWebhook(
  pool: Pool,
  target: DemoTarget,
  config: CoreConfig,
): Promise<number> {
  return demoTx(pool, target, async (client) => {
    let written = 0;
    const id = demoId(target.tenantId, 'webhook');
    const existing = await client.query(
      'SELECT 1 FROM app.webhook_subscriptions WHERE tenant_id = $1 AND id = $2',
      [target.tenantId, id],
    );
    if ((existing.rowCount ?? 0) === 0) {
      const secret = new WebhookSecretBox(config).seal(id, newWebhookSecret());
      const inserted = await client.query(
        `INSERT INTO app.webhook_subscriptions
           (id, tenant_id, organization_id, name, url, secret_ciphertext, event_types, created_by)
         VALUES ($1, $2, $3, 'Order system (demo)', 'https://example.com/business-os/webhook', $4, ARRAY['approval.decided'], $5)
         ON CONFLICT (id) DO NOTHING`,
        [id, target.tenantId, target.organizationId, secret, target.users.founder.userId],
      );
      written += inserted.rowCount ?? 0;
    }
    const event = await client.query<{ id: string }>(
      `SELECT id FROM app.domain_events
       WHERE tenant_id = $1 AND organization_id = $2 AND type = 'approval.decided'
       ORDER BY occurred_at DESC, id DESC LIMIT 1`,
      [target.tenantId, target.organizationId],
    );
    const eventId = event.rows[0]?.id;
    if (!eventId) {
      throw new DemoDataError('No approval.decided event yet: the invoice history makes one');
    }
    const deliveryId = demoId(target.tenantId, 'webhook-delivery');
    const delivery = await client.query(
      `INSERT INTO app.webhook_deliveries
         (id, tenant_id, organization_id, subscription_id, event_id, replay_seq, status, attempts, response_status, last_error)
       SELECT $1, $2, $3, $4, $5, 0, 'dead', 5, 500, 'The receiver answered 500 five times (demo).'
       WHERE NOT EXISTS (SELECT 1 FROM app.webhook_deliveries WHERE tenant_id = $2 AND subscription_id = $4)
       ON CONFLICT DO NOTHING`,
      [deliveryId, target.tenantId, target.organizationId, id, eventId],
    );
    written += delivery.rowCount ?? 0;
    return written;
  });
}

export async function seedDemoConnection(
  pool: Pool,
  target: DemoTarget,
  config: CoreConfig,
): Promise<number> {
  return demoTx(pool, target, async (client) => {
    let written = 0;
    const secrets = new IntegrationSecrets(config);
    const id = demoId(target.tenantId, 'echo-connection');
    const existing = await client.query(
      'SELECT 1 FROM app.integration_connections WHERE tenant_id = $1 AND id = $2',
      [target.tenantId, id],
    );
    if ((existing.rowCount ?? 0) === 0) {
      const inserted = await client.query(
        `INSERT INTO app.integration_connections
           (id, tenant_id, organization_id, adapter_key, name, config, credentials_ciphertext, status, last_ok_at, created_by)
         VALUES ($1, $2, $3, 'echo', 'Echo test connection', '{}'::jsonb, $4, 'active', now(), $5)
         ON CONFLICT (id) DO NOTHING`,
        [
          id,
          target.tenantId,
          target.organizationId,
          secrets.sealCredentials(id, { secret: randomBytes(16).toString('hex') }),
          target.users.founder.userId,
        ],
      );
      written += inserted.rowCount ?? 0;
    }
    const callId = demoId(target.tenantId, 'echo-dead-call');
    const input = { message: 'demo call', ref: 'DEMO-1' };
    const call = await client.query(
      `INSERT INTO app.integration_calls
         (id, tenant_id, organization_id, connection_id, direction, operation, idempotency_key, status, attempts, max_attempts, input_ciphertext, request_summary, error, finished_at)
       VALUES ($1, $2, $3, $4, 'out', 'echo', 'demo-dead-call-1', 'dead', 5, 5, $5, $6::jsonb, 'The outside service did not answer (demo).', now())
       ON CONFLICT DO NOTHING`,
      [
        callId,
        target.tenantId,
        target.organizationId,
        id,
        secrets.sealInput(callId, input),
        JSON.stringify(summarize(input)),
      ],
    );
    written += call.rowCount ?? 0;
    return written;
  });
}
