import { z } from 'zod';

/** What a webhook receiver gets as the request body, and what `docs/api.md` documents. The tenant id is not in it. */
export const DomainEventEnvelopeSchema = z.object({
  /** app.domain_events.id */
  id: z.guid(),
  /** A key of DOMAIN_EVENTS. */
  type: z.string(),
  version: z.number().int().min(1),
  /** ISO instant. */
  occurredAt: z.iso.datetime({ offset: true }),
  entityType: z.string(),
  entityId: z.guid(),
  /** The shape registered for `type`. */
  payload: z.unknown(),
});
export type DomainEventEnvelope = z.infer<typeof DomainEventEnvelopeSchema>;
