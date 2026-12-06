// Webhook rules (unit X-S04): backoff, error text, status changes, DTOs and the envelope.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/webhooks/webhooks.rules.test.ts
import { ConflictException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { DomainEventEnvelopeSchema } from '@bos/contracts';

import { FieldCipherError } from '../crypto/field-cipher';
import { OutboundUrlRefusedError } from '../net/outbound-url.guard';
import { OutboundCallError } from '../net/pinned-https';
import {
  answerError,
  cutLastError,
  deliveryDto,
  describeDeliveryFailure,
  envelopeBody,
  statusChange,
  subscriptionDto,
  webhookBackoffMinutes,
  type WebhookDeliveryRow,
  type WebhookSubscriptionRow,
} from './webhooks.rules';

const T0 = new Date('2026-01-01T00:00:00Z');
const ID1 = '00000000-0000-4000-8000-000000000001';
const ID2 = '00000000-0000-4000-8000-000000000002';

const SUB: WebhookSubscriptionRow = {
  id: ID1,
  tenantId: ID2,
  organizationId: ID2,
  name: 'ERP',
  url: 'https://receiver.example/hooks',
  secretCiphertext: Buffer.from('sealed'),
  eventTypes: ['approval.decided'],
  status: 'active',
  consecutiveFailures: 2,
  disabledReason: null,
  createdBy: ID2,
  version: 3,
  createdAt: T0,
  updatedAt: T0,
  deletedAt: null,
};

const DELIVERY: WebhookDeliveryRow = {
  id: ID1,
  tenantId: ID2,
  organizationId: ID2,
  subscriptionId: ID1,
  eventId: ID2,
  replaySeq: 0,
  status: 'pending',
  attempts: 1,
  nextAttemptAt: T0,
  claimedAt: null,
  responseStatus: 503,
  lastError: 'Receiver answered 503',
  deliveredAt: null,
  createdAt: T0,
};

describe('webhook rules', () => {
  it('U1 waits 1, 5, 10, 20 minutes', () => {
    expect([1, 2, 3, 4, 5, 9].map(webhookBackoffMinutes)).toEqual([1, 5, 10, 20, 24, 24]);
  });

  it('U2 cuts error text to 2 KiB', () => {
    expect(cutLastError('x'.repeat(3000))).toHaveLength(2048);
    expect(cutLastError('short')).toBe('short');
    expect(answerError(503, 'busy')).toBe('Receiver answered 503: busy');
    expect(answerError(500, '')).toBe('Receiver answered 500');
    expect(answerError(500, 'y'.repeat(5000))).toHaveLength(2048);
    // Postgres text cannot hold a zero byte; a receiver's answer may carry one.
    expect(answerError(502, 'bad\u0000gate')).toBe('Receiver answered 502: badgate');
  });

  it('U3 describes a failure without quoting the address', () => {
    expect(
      describeDeliveryFailure(new OutboundUrlRefusedError('outbound URL refused: not https')),
    ).toBe('outbound URL refused: not https');
    expect(describeDeliveryFailure(new OutboundCallError('outbound call timed out'))).toBe(
      'outbound call timed out',
    );
    expect(describeDeliveryFailure(new FieldCipherError('value failed authentication'))).toBe(
      'field-cipher: value failed authentication',
    );
    expect(describeDeliveryFailure(new TypeError('https://secret.example/x'))).toBe(
      'delivery failed: TypeError',
    );
    expect(describeDeliveryFailure('text')).toBe('delivery failed: unknown error');
  });

  it.each([
    ['active', undefined, 'none'],
    ['paused', undefined, 'none'],
    ['disabled', undefined, 'none'],
    ['active', 'active', 'none'],
    ['active', 'paused', 'pause'],
    ['paused', 'paused', 'none'],
    ['paused', 'active', 'resume'],
    ['disabled', 'active', 'resume'],
  ] as const)('U4 status change %s -> %s is %s', (from, to, expected) => {
    expect(statusChange(from, to)).toBe(expected);
  });

  it('U4 refuses pausing a switched-off webhook', () => {
    expect(() => statusChange('disabled', 'paused')).toThrow(ConflictException);
    expect(() => statusChange('disabled', 'paused')).toThrow(
      'A switched-off webhook can only be turned back on.',
    );
  });

  it('U5 maps rows to DTOs without the secret', () => {
    const dto = subscriptionDto(SUB, null);
    expect(dto).not.toHaveProperty('secretCiphertext');
    expect(dto).not.toHaveProperty('secret');
    expect(dto).toEqual({
      id: ID1,
      name: 'ERP',
      url: 'https://receiver.example/hooks',
      eventTypes: ['approval.decided'],
      status: 'active',
      consecutiveFailures: 2,
      disabledReason: null,
      lastDelivery: null,
      version: 3,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(subscriptionDto(SUB, { status: 'dead', at: T0 }).lastDelivery).toEqual({
      status: 'dead',
      at: '2026-01-01T00:00:00.000Z',
    });
    expect(deliveryDto(DELIVERY, 'approval.decided').nextAttemptAt).toBe(
      '2026-01-01T00:00:00.000Z',
    );
    const delivered = deliveryDto(
      { ...DELIVERY, status: 'delivered', deliveredAt: T0 },
      'approval.decided',
    );
    expect(delivered.nextAttemptAt).toBeNull();
    expect(delivered.deliveredAt).toBe('2026-01-01T00:00:00.000Z');
    expect(delivered.eventType).toBe('approval.decided');
  });

  it('U6 builds the envelope in a fixed key order', () => {
    const body = envelopeBody({
      id: ID1,
      type: 'approval.decided',
      typeVersion: 1,
      occurredAt: T0,
      entityType: 'approval_request',
      entityId: ID2,
      payload: { outcome: 'approved' },
    });
    expect(body).toBe(
      `{"id":"${ID1}","type":"approval.decided","version":1,"occurredAt":"2026-01-01T00:00:00.000Z","entityType":"approval_request","entityId":"${ID2}","payload":{"outcome":"approved"}}`,
    );
    expect(DomainEventEnvelopeSchema.safeParse(JSON.parse(body)).success).toBe(true);
  });
});
