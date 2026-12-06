// How another lane adds an adapter: write apps/api/src/modules/<module>/<name>.adapter.ts exporting one
// IntegrationAdapter. In that module (one the worker also loads, if the adapter makes outbound calls) import
// IntegrationsCoreModule and call integrations.registerAdapter(<adapter>) in onModuleInit. Throw
// AdapterRetryableError for a failure worth retrying and AdapterPermanentError for one that is not. Never write a
// table, a queue or a retry: the frame does that. Do network work only through ctx.fetch.
import type { z } from 'zod';

import type { DbTransaction } from '../db/db.module';

export interface AdapterContext {
  tenantId: string;
  organizationId: string;
  connectionId: string;
  /**
   * The integration_calls row id: the same across every retry and reclaim of one call. An adapter whose operation has
   * a side effect must send it as the provider's idempotency key, so a call run twice after a crash acts once. For
   * test() it is a fresh id with no row; for an inbound handler it is the inbound call row.
   */
  readonly callId: string;
  /** Parsed by the adapter's configSchema. */
  config: unknown;
  /** Parsed by the adapter's credentialSchema; null when the adapter has none. */
  credentials: unknown;
  correlationId: string;
  /** fetch with the outbound rules applied: https only, public address only, 10 s timeout. */
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
}

export class AdapterRetryableError extends Error {}
export class AdapterPermanentError extends Error {}

export interface AdapterOperation<I = unknown, O = unknown> {
  input: z.ZodType<I>;
  output: z.ZodType<O>;
  /** Attempts before the call goes dead. Default 5. */
  maxAttempts?: number;
  run(ctx: AdapterContext, input: I): Promise<{ output: O; externalRef?: string }>;
}

export interface InboundRequest {
  headers: Readonly<Record<string, string>>;
  rawBody: Buffer;
}

export interface InboundMessage {
  /** The provider's own id of the message: the idempotency key of the inbound call row. */
  id: string;
  body: unknown;
}

export interface IntegrationAdapter {
  key: string;
  configSchema: z.ZodType;
  credentialSchema: z.ZodType | null;
  operations: Readonly<Record<string, AdapterOperation>>;
  inbound?: {
    /** Returns the message when the signature is good, null when it is not. */
    verify(request: InboundRequest, credentials: unknown): Promise<InboundMessage | null>;
    handle(ctx: AdapterContext, message: InboundMessage, tx: DbTransaction): Promise<void>;
  };
  /** "Test connection". Resolves when the provider answers; throws with a plain message when it does not. */
  test(ctx: AdapterContext): Promise<void>;
}
