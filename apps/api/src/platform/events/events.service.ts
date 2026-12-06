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
  async publish(tx: DbTransaction, event: PublishEventInput): Promise<{ id: string }> {
    if (!isDomainEventType(event.type)) throw new UnknownDomainEventError(event.type);
    const definition = domainEvent(event.type);
    const payload = definition.payload.parse(event.payload);

    // Scope, actor and correlation come from withTx's settings only, never from the caller.
    const result = await tx.execute<{
      tenant_id: string | null;
      organization_id: string | null;
      actor_kind: string | null;
      actor_id: string | null;
      correlation_id: string | null;
    }>(
      sql`SELECT current_setting('bos.tenant_id', true) AS tenant_id, current_setting('bos.organization_id', true) AS organization_id, current_setting('bos.actor_kind', true) AS actor_kind, current_setting('bos.actor_id', true) AS actor_id, current_setting('bos.correlation_id', true) AS correlation_id`,
    );
    const row = result.rows[0];
    // A pooled connection reads an unset setting as '' after an earlier transaction, so '' counts as unset.
    if (!row?.tenant_id || !row.organization_id || !row.actor_id || !row.correlation_id) {
      throw new Error(
        'publish() needs a transaction opened with withTx (bos.tenant_id is not set)',
      );
    }
    const actorKind = DOMAIN_EVENT_ACTOR_KINDS.find((kind) => kind === row.actor_kind);
    if (actorKind === undefined) {
      throw new Error('publish(): unknown actor kind: ' + String(row.actor_kind));
    }

    const [inserted] = await tx
      .insert(domainEvents)
      .values({
        tenantId: row.tenant_id,
        organizationId: row.organization_id,
        type: definition.type,
        typeVersion: definition.version,
        entityType: definition.entityType,
        entityId: event.entityId,
        payload,
        actorKind,
        actorId: row.actor_id,
        correlationId: row.correlation_id,
      })
      .returning({ id: domainEvents.id });
    if (!inserted) throw new Error('publish(): the insert returned no row');
    return { id: inserted.id };
  }
}
