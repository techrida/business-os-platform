// Webhook contracts (unit X-S04): receiver headers, request bodies, the webhook.test event and the alert rule.
// Run with: pnpm --filter @bos/contracts test
import { describe, expect, it } from 'vitest';

import { ALERT_RULES } from './alerts.js';
import { domainEvent } from './events/index.js';
import {
  CreateWebhookBodySchema,
  isSubscribableEventType,
  ListWebhookDeliveriesQuerySchema,
  UpdateWebhookBodySchema,
  WEBHOOK_AUTO_DISABLE_AFTER,
  WEBHOOK_DELIVERY_HEADER,
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_EVENT_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_SUBSCRIPTION_STATUSES,
  WEBHOOK_TIMEOUT_MS,
} from './webhooks.js';

const GOOD = {
  name: 'ERP',
  url: 'https://erp.example/hooks',
  eventTypes: ['approval.decided'],
};

describe('webhook contracts', () => {
  it('C1 fixes the receiver headers, the timeout and the switch-off count', () => {
    expect(WEBHOOK_SIGNATURE_HEADER).toBe('X-BOS-Signature');
    expect(WEBHOOK_EVENT_HEADER).toBe('X-BOS-Event');
    expect(WEBHOOK_DELIVERY_HEADER).toBe('X-BOS-Delivery');
    expect(WEBHOOK_TIMEOUT_MS).toBe(10_000);
    expect(WEBHOOK_AUTO_DISABLE_AFTER).toBe(20);
    expect(WEBHOOK_SUBSCRIPTION_STATUSES).toEqual(['active', 'paused', 'disabled']);
    expect(WEBHOOK_DELIVERY_STATUSES).toEqual(['pending', 'sending', 'delivered', 'dead']);
  });

  it('C2 accepts a new webhook and trims its name', () => {
    const body = CreateWebhookBodySchema.parse({ ...GOOD, name: '  ERP  ' });
    expect(body.name).toBe('ERP');
  });

  it.each([
    ['an http url', { url: 'http://erp.example/hooks' }],
    ['a url of 2001 characters', { url: 'https://' + 'a'.repeat(1993) }],
    ['no event types', { eventTypes: [] }],
    ['an unknown event type', { eventTypes: ['nope.never'] }],
    ['a test-only event type', { eventTypes: ['webhook.test'] }],
    ['a repeated event type', { eventTypes: ['approval.decided', 'approval.decided'] }],
    ['an empty name', { name: '' }],
    ['a blank name', { name: '   ' }],
    ['a name of 121 characters', { name: 'x'.repeat(121) }],
    ['an extra key', { secret: 'x' }],
  ])('C3 refuses a bad new webhook: %s', (_label, change) => {
    expect(CreateWebhookBodySchema.safeParse({ ...GOOD, ...change }).success).toBe(false);
  });

  it('C4 an update names a version and at least one allowed change', () => {
    expect(UpdateWebhookBodySchema.safeParse({ version: 1 }).success).toBe(false);
    expect(UpdateWebhookBodySchema.safeParse({ version: 1, status: 'disabled' }).success).toBe(
      false,
    );
    expect(UpdateWebhookBodySchema.safeParse({ version: 0, name: 'a' }).success).toBe(false);
    expect(UpdateWebhookBodySchema.safeParse({ version: 2, status: 'paused' }).success).toBe(true);
  });

  it('C5 webhook.test is registered as a test-only event', () => {
    const d = domainEvent('webhook.test');
    expect(d.version).toBe(1);
    expect(d.entityType).toBe('webhook_subscription');
    expect(d.owner).toBe('platform');
    expect(d.webhook).toBe(false);
    expect(d.payload.safeParse({ message: 'Test delivery from Business OS' }).success).toBe(true);
    expect(d.payload.safeParse({ message: 'x' }).success).toBe(false);
    expect(isSubscribableEventType('approval.decided')).toBe(true);
    expect(isSubscribableEventType('webhook.test')).toBe(false);
    expect(isSubscribableEventType('nope.never')).toBe(false);
    expect(isSubscribableEventType('constructor')).toBe(false);
  });

  it('C6 adds the webhooks.dead alert rule', () => {
    expect(ALERT_RULES.filter((rule) => rule === 'webhooks.dead')).toHaveLength(1);
  });

  it('C7 reads the delivery list query', () => {
    expect(ListWebhookDeliveriesQuerySchema.parse({})).toEqual({ limit: 25, offset: 0 });
    expect(
      ListWebhookDeliveriesQuerySchema.parse({ limit: '10', offset: '20', status: 'dead' }),
    ).toEqual({ limit: 10, offset: 20, status: 'dead' });
    expect(ListWebhookDeliveriesQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(ListWebhookDeliveriesQuerySchema.safeParse({ status: 'lost' }).success).toBe(false);
  });
});
