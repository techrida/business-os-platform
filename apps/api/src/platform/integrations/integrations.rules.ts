// Pure helpers of the adapter frame: DTO mappers, summaries, redaction, back-off and the error makers.
import type { IntegrationCallDto, IntegrationConnectionDto } from '@bos/contracts';
import type { integrationCalls, integrationConnections } from '@bos/db';
import type {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import type { DbTransaction } from '../db/db.module';
import type { TxScope } from '../db/tx';

export type ConnectionRow = typeof integrationConnections.$inferSelect;
export type CallRow = typeof integrationCalls.$inferSelect;

const notImplemented = (): never => {
  throw new Error('not implemented');
};

export function toConnectionDto(_row: ConnectionRow): IntegrationConnectionDto {
  return notImplemented();
}

export function toCallDto(_row: CallRow): IntegrationCallDto {
  return notImplemented();
}

/** Top-level keys only, never values: `{ keys: string[] }` for an object, `{ type: <typeof> }` otherwise. */
export function summarize(_value: unknown): { keys: string[] } | { type: string } {
  return notImplemented();
}

/** Every string of `secrets` with 4 or more characters replaced by `[redacted]`, then cut to SUMMARY_MAX_CHARS. */
export function redact(_text: string, _secrets: readonly string[]): string {
  return notImplemented();
}

/** Every string value found anywhere inside `credentials` (objects and arrays walked). */
export function secretStringsOf(_credentials: unknown): string[] {
  return notImplemented();
}

/** Minutes to wait after failure number `failures` (1-based); copy of outbox.drainer.ts:37-40. */
export function backoffMinutes(_failures: number): number {
  return notImplemented();
}

/** The tenant and entity a withTx transaction was opened with; copy of requests.service.ts scopeOf. */
export function txScopeOf(_tx: DbTransaction): Promise<TxScope> {
  return notImplemented();
}

export const connectionNotFound = (): NotFoundException => notImplemented();
export const callNotFound = (): NotFoundException => notImplemented();
export const conflict = (_message: string): ConflictException => notImplemented();
export const callNotDead = (): ConflictException => notImplemented();
export function unprocessable(
  _field: string,
  _rule: string,
  _message: string,
): UnprocessableEntityException {
  return notImplemented();
}
