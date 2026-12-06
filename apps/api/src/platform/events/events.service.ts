import { domainEvent, isDomainEventType } from '@bos/contracts';
import { DOMAIN_EVENT_ACTOR_KINDS, domainEvents } from '@bos/db';
import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { DbTransaction } from '../db/db.module';

export interface PublishEventInput {
  /** A key of DOMAIN_EVENTS. */
  type: string;
  /** The record the event is about. Its entity type comes from the registry. */
  entityId: string;
  /** Checked against the registered payload schema; a mismatch throws. */
  payload: unknown;
}

export class UnknownDomainEventError extends Error {
  readonly code = 'unknown_domain_event';

  constructor(type: string) {
    super('Unknown domain event type: ' + type);
    this.name = 'UnknownDomainEventError';
  }
}

/** Records domain events for outside systems. The only writer of app.domain_events. */
@Injectable()
export class EventsService {
  /** Call inside the business transaction. The row commits or rolls back with it. */
  publish(tx: DbTransaction, event: PublishEventInput): Promise<{ id: string }> {
    return Promise.reject(new Error('not implemented'));
  }
}
