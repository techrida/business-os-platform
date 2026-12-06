// Pure helpers of the adapter frame: DTO mappers, summaries, redaction, back-off and the error makers.
import type { IntegrationCallDto, IntegrationConnectionDto } from '@bos/contracts';
import type { integrationCalls, integrationConnections } from '@bos/db';
import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { DbTransaction } from '../db/db.module';
import type { TxScope } from '../db/tx';
import type { AdapterContext, IntegrationAdapter } from './adapter';
import type { IntegrationSecrets } from './integration-secrets';
import { BACKOFF_MIN, SUMMARY_MAX_CHARS } from './integrations.constants';

export type ConnectionRow = typeof integrationConnections.$inferSelect;
export type CallRow = typeof integrationCalls.$inferSelect;

const iso = (d: Date | null): string | null => (d === null ? null : d.toISOString());

export function toConnectionDto(row: ConnectionRow): IntegrationConnectionDto {
  return {
    id: row.id,
    adapterKey: row.adapterKey,
    name: row.name,
    config: row.config,
    hasCredentials: row.credentialsCiphertext !== null,
    status: row.status,
    consecutiveFailures: row.consecutiveFailures,
    lastOkAt: iso(row.lastOkAt),
    lastError: row.lastError,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toCallDto(row: CallRow): IntegrationCallDto {
  const waiting = row.status === 'queued' || row.status === 'running';
  return {
    id: row.id,
    connectionId: row.connectionId,
    direction: row.direction,
    operation: row.operation,
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    nextAttemptAt: waiting ? row.nextAttemptAt.toISOString() : null,
    requestSummary: row.requestSummary ?? null,
    responseSummary: row.responseSummary ?? null,
    externalRef: row.externalRef,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    finishedAt: iso(row.finishedAt),
  };
}

/** Top-level keys only, never values: `{ keys: string[] }` for an object, `{ type: <typeof> }` otherwise. */
export function summarize(value: unknown): { keys: string[] } | { type: string } {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return { keys: Object.keys(value).sort().slice(0, 50) };
  }
  return { type: Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value };
}

/** Every string of `secrets` with 4 or more characters replaced by `[redacted]`, then cut to SUMMARY_MAX_CHARS. */
export function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of [...secrets]
    .filter((s) => s.length >= 4)
    .sort((a, b) => b.length - a.length)) {
    out = out.split(secret).join('[redacted]');
  }
  return out.slice(0, SUMMARY_MAX_CHARS);
}

/** Every string value found anywhere inside `credentials` (objects and arrays walked). */
export function secretStringsOf(credentials: unknown): string[] {
  const found: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === 'string') found.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (typeof value === 'object' && value !== null) Object.values(value).forEach(walk);
  };
  walk(credentials);
  return found;
}

/** Minutes to wait after failure number `failures` (1-based); copy of outbox.drainer.ts:37-40. */
export function backoffMinutes(failures: number): number {
  return BACKOFF_MIN[Math.min(failures, BACKOFF_MIN.length) - 1] ?? BACKOFF_MIN[0];
}

/** The tenant and entity a withTx transaction was opened with; copy of requests.service.ts scopeOf. */
export async function txScopeOf(tx: DbTransaction): Promise<TxScope> {
  const result = await tx.execute<{ tenant_id: string | null; organization_id: string | null }>(
    sql`SELECT current_setting('bos.tenant_id', true) AS tenant_id, current_setting('bos.organization_id', true) AS organization_id`,
  );
  const row = result.rows[0];
  if (!row?.tenant_id || !row.organization_id) {
    throw new Error(
      'IntegrationsService needs a transaction opened with withTx (bos.tenant_id is not set)',
    );
  }
  return { tenantId: row.tenant_id, organizationId: row.organization_id };
}

export const connectionNotFound = (): NotFoundException =>
  new NotFoundException({ code: 'not_found', message: 'Connection not found' });
export const callNotFound = (): NotFoundException =>
  new NotFoundException({ code: 'not_found', message: 'Call not found' });
export const conflict = (message: string): ConflictException =>
  new ConflictException({ code: 'conflict', message });
export const callNotDead = (): ConflictException =>
  new ConflictException({
    code: 'integration_call_not_dead',
    message: 'Only a call that has stopped retrying can be retried.',
  });

/** A frame rule refused the request; `field` is the body field the client shows the message next to. */
export function unprocessable(
  field: string,
  rule: string,
  message: string,
): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'unprocessable',
    message,
    details: { [field]: message, rule },
    fieldErrors: { [field]: message },
  });
}

/**
 * The adapter context of a connection: settings and credentials parsed by the adapter. Throws when the stored data
 * does not fit (the caller turns that into its own plain message, never the zod text).
 */
export function adapterContext(
  adapter: IntegrationAdapter,
  row: ConnectionRow,
  secrets: Pick<IntegrationSecrets, 'openCredentials'>,
  correlationId: string,
  fetchFn: AdapterContext['fetch'],
  callId: string,
): AdapterContext {
  const config: unknown = adapter.configSchema.parse(row.config);
  const opened =
    row.credentialsCiphertext === null
      ? null
      : secrets.openCredentials(row.id, row.credentialsCiphertext);
  const credentials: unknown = adapter.credentialSchema?.parse(opened) ?? null;
  return {
    tenantId: row.tenantId,
    organizationId: row.organizationId,
    connectionId: row.id,
    callId,
    config,
    credentials,
    correlationId,
    fetch: fetchFn,
  };
}
