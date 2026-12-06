import type { z } from 'zod';

import { COMMERCIAL_DOMAIN_EVENTS } from './commercial.js';
import { FINANCE_DOMAIN_EVENTS } from './finance.js';
import { PEOPLE_DOMAIN_EVENTS } from './people.js';
import { PLATFORM_DOMAIN_EVENTS } from './platform.js';
import { SUPPLY_DOMAIN_EVENTS } from './supply.js';

export type DomainEventLane = 'platform' | 'finance' | 'people' | 'supply' | 'commercial';

export interface DomainEventDefinition {
  /** `<entity>.<past_tense_verb>`, lower case, words inside a segment joined by `_`, for example `purchase_order.issued`. */
  type: string;
  /** Starts at 1. A change that breaks a consumer adds a new entry with the next number; the old one stays. */
  version: number;
  owner: DomainEventLane;
  /** The word the audit trail uses for the record (`audit.audit_events.entity_type`). */
  entityType: string;
  /** One sentence. Shown on the Webhooks screen and in `docs/api.md`. */
  description: string;
  /** Shape of `payload`. No secret, no file bytes, no salary or personal identifier. */
  payload: z.ZodType;
  /** `true`: a webhook subscription may name this type. */
  webhook: boolean;
}

const ALL: readonly DomainEventDefinition[] = [
  ...PLATFORM_DOMAIN_EVENTS,
  ...FINANCE_DOMAIN_EVENTS,
  ...PEOPLE_DOMAIN_EVENTS,
  ...SUPPLY_DOMAIN_EVENTS,
  ...COMMERCIAL_DOMAIN_EVENTS,
];

/** Every registered event type, keyed by `type`. Built from the five lane files; nobody edits this file after Wave 0. */
export const DOMAIN_EVENTS: Readonly<Record<string, DomainEventDefinition>> = Object.fromEntries(
  ALL.map((definition) => [definition.type, definition]),
);
/** The keys of DOMAIN_EVENTS, sorted A to Z. */
export const DOMAIN_EVENT_TYPES: readonly string[] = Object.keys(DOMAIN_EVENTS).sort();

/** Own keys only: `'constructor'` and `'toString'` are not event types. */
export function isDomainEventType(type: string): boolean {
  return Object.hasOwn(DOMAIN_EVENTS, type);
}

/** The definition of a registered type. Throws `Error('Unknown domain event type: <type>')` for any other text. */
export function domainEvent(type: string): DomainEventDefinition {
  const definition = isDomainEventType(type) ? DOMAIN_EVENTS[type] : undefined;
  if (definition === undefined) throw new Error('Unknown domain event type: ' + type);
  return definition;
}
