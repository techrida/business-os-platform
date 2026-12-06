// The domain event registry (unit X-S03): one list per lane, merged into DOMAIN_EVENTS, and the webhook envelope.
// Run with: pnpm --filter @bos/contracts test
import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { COMMERCIAL_DOMAIN_EVENTS } from './commercial.js';
import { DomainEventEnvelopeSchema } from './envelope.js';
import { FINANCE_DOMAIN_EVENTS } from './finance.js';
import { PEOPLE_DOMAIN_EVENTS } from './people.js';
import { PLATFORM_DOMAIN_EVENTS } from './platform.js';
import { DOMAIN_EVENTS, DOMAIN_EVENT_TYPES, domainEvent, isDomainEventType } from './registry.js';
import { SUPPLY_DOMAIN_EVENTS } from './supply.js';

const LANES = [
  ['platform', PLATFORM_DOMAIN_EVENTS],
  ['finance', FINANCE_DOMAIN_EVENTS],
  ['people', PEOPLE_DOMAIN_EVENTS],
  ['supply', SUPPLY_DOMAIN_EVENTS],
  ['commercial', COMMERCIAL_DOMAIN_EVENTS],
] as const;
const ALL = LANES.flatMap(([, list]) => list);

describe('domain event registry', () => {
  it('registers each type once', () => {
    expect(DOMAIN_EVENT_TYPES).toHaveLength(ALL.length);
    for (const d of ALL) expect(DOMAIN_EVENTS[d.type]).toBe(d);
  });

  it('names every type as entity.verb in lower case', () => {
    for (const d of ALL) {
      expect(d.type).toMatch(/^[a-z][a-z_]*(\.[a-z][a-z_]*)+$/);
      expect(Number.isInteger(d.version) && d.version >= 1, d.type).toBe(true);
      expect(d.description, d.type).not.toBe('');
      expect(d.entityType, d.type).not.toBe('');
    }
    expect(DOMAIN_EVENT_TYPES).toContain('approval.decided');
  });

  describe("keeps each lane's events in that lane's file", () => {
    it.each(LANES)('%s', (lane, list) => {
      for (const d of list) expect(d.owner, d.type).toBe(lane);
    });

    it('owns approval.decided in platform', () => {
      expect(domainEvent('approval.decided').owner).toBe('platform');
    });
  });

  it('finds a registered type and throws on an unknown one', () => {
    expect(domainEvent('approval.decided')).toMatchObject({
      version: 1,
      entityType: 'approval_request',
      webhook: true,
    });
    expect(isDomainEventType('approval.decided')).toBe(true);
    expect(isDomainEventType('nope.never')).toBe(false);
    expect(isDomainEventType('constructor')).toBe(false);
    expect(isDomainEventType('')).toBe(false);
    expect(() => domainEvent('nope.never')).toThrow('Unknown domain event type: nope.never');
    expect(() => domainEvent('toString')).toThrow('Unknown domain event type: toString');
  });

  it('approval.decided accepts its payload and refuses anything else', () => {
    const schema = domainEvent('approval.decided').payload;
    const valid = {
      requestId: randomUUID(),
      documentType: 'test_memo',
      documentId: randomUUID(),
      outcome: 'returned',
    };
    expect(schema.safeParse(valid).success).toBe(true);
    expect(schema.safeParse({ ...valid, outcome: 'cancelled' }).success).toBe(false);
    expect(schema.safeParse({ ...valid, requestId: 'x' }).success).toBe(false);
    const { documentId: _documentId, ...withoutDocument } = valid;
    expect(schema.safeParse(withoutDocument).success).toBe(false);
    expect(schema.safeParse({ ...valid, amount: '1.00' }).success).toBe(false);
  });

  it('the envelope schema accepts a full event and refuses a bad id', () => {
    const event = {
      id: randomUUID(),
      type: 'approval.decided',
      version: 1,
      occurredAt: '2026-11-09T06:00:00.000Z',
      entityType: 'approval_request',
      entityId: randomUUID(),
      payload: {},
    };
    expect(DomainEventEnvelopeSchema.safeParse(event).success).toBe(true);
    expect(DomainEventEnvelopeSchema.safeParse({ ...event, id: '1' }).success).toBe(false);
    expect(DomainEventEnvelopeSchema.safeParse({ ...event, version: 0 }).success).toBe(false);
  });
});
