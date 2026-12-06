// Webhook rules (unit X-S04): backoff, error text, status changes, DTOs, the envelope and the error makers.
// Pure functions: no database, no network.
import type {
  DomainEventEnvelope,
  WebhookDeliveryDto,
  WebhookDeliveryStatus,
  WebhookSubscriptionDto,
  WebhookSubscriptionStatus,
} from '@bos/contracts';
import type { webhookDeliveries, webhookSubscriptions } from '@bos/db';
import {
  ConflictException,
  HttpException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { FieldCipherError } from '../crypto/field-cipher';
import { pgErrorCode } from '../db/busy';
import { OutboundUrlRefusedError } from '../net/outbound-url.guard';
import { OutboundCallError } from '../net/pinned-https';
import { WEBHOOK_BACKOFF_MIN, WEBHOOK_LAST_ERROR_MAX } from './webhooks.constants';

export type WebhookSubscriptionRow = typeof webhookSubscriptions.$inferSelect;
export type WebhookDeliveryRow = typeof webhookDeliveries.$inferSelect;
export type StatusChange = 'none' | 'pause' | 'resume';

export const URL_REFUSED_MESSAGE =
  'This address cannot be used. Use a public https address that Business OS can reach.';

export function webhookBackoffMinutes(failures: number): number {
  return (
    WEBHOOK_BACKOFF_MIN[Math.min(failures, WEBHOOK_BACKOFF_MIN.length) - 1] ??
    WEBHOOK_BACKOFF_MIN[0]
  );
}

export function cutLastError(text: string): string {
  // Postgres text cannot hold a zero byte, and a receiver's answer may carry one.
  const clean = text.replaceAll('\u0000', '');
  return clean.length > WEBHOOK_LAST_ERROR_MAX ? clean.slice(0, WEBHOOK_LAST_ERROR_MAX) : clean;
}

export function answerError(status: number, bodyText: string): string {
  return cutLastError(
    bodyText === '' ? `Receiver answered ${status}` : `Receiver answered ${status}: ${bodyText}`,
  );
}

export function describeDeliveryFailure(error: unknown): string {
  // Only the fixed texts of these three hold no URL, address or key; any other message could quote the URL.
  if (
    error instanceof OutboundUrlRefusedError ||
    error instanceof OutboundCallError ||
    error instanceof FieldCipherError
  ) {
    return error.message;
  }
  if (error instanceof Error) return `delivery failed: ${error.name}`;
  return 'delivery failed: unknown error';
}

export function statusChange(
  from: WebhookSubscriptionStatus,
  to: 'active' | 'paused' | undefined,
): StatusChange {
  if (to === undefined) return 'none';
  if (from === 'active' && to === 'paused') return 'pause';
  if (from === 'paused' && to === 'active') return 'resume';
  if (from === 'disabled' && to === 'active') return 'resume';
  // The design has only Resume from a switched-off webhook.
  if (from === 'disabled' && to === 'paused') throw disabledCannotPause();
  return 'none';
}

export function subscriptionDto(
  row: WebhookSubscriptionRow,
  lastDelivery: { status: WebhookDeliveryStatus; at: Date } | null,
): WebhookSubscriptionDto {
  // Never copy secretCiphertext.
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    eventTypes: row.eventTypes,
    status: row.status,
    consecutiveFailures: row.consecutiveFailures,
    disabledReason: row.disabledReason,
    lastDelivery:
      lastDelivery === null
        ? null
        : { status: lastDelivery.status, at: lastDelivery.at.toISOString() },
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function deliveryDto(row: WebhookDeliveryRow, eventType: string): WebhookDeliveryDto {
  return {
    id: row.id,
    subscriptionId: row.subscriptionId,
    eventId: row.eventId,
    eventType,
    replaySeq: row.replaySeq,
    status: row.status,
    attempts: row.attempts,
    nextAttemptAt: row.status === 'pending' ? row.nextAttemptAt.toISOString() : null,
    responseStatus: row.responseStatus,
    lastError: row.lastError,
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** The request body. Key order is fixed: the text is signed as built. */
export function envelopeBody(event: {
  id: string;
  type: string;
  typeVersion: number;
  occurredAt: Date;
  entityType: string;
  entityId: string;
  payload: unknown;
}): string {
  const envelope: DomainEventEnvelope = {
    id: event.id,
    type: event.type,
    version: event.typeVersion,
    occurredAt: event.occurredAt.toISOString(),
    entityType: event.entityType,
    entityId: event.entityId,
    payload: event.payload,
  };
  return JSON.stringify(envelope);
}

export const webhookNotFound = (): NotFoundException =>
  new NotFoundException({ code: 'not_found', message: 'Webhook not found' });
export const deliveryNotFound = (): NotFoundException =>
  new NotFoundException({ code: 'not_found', message: 'Webhook delivery not found' });
export const nameTaken = (): ConflictException =>
  new ConflictException({ code: 'conflict', message: 'A webhook with this name already exists' });
export const disabledCannotPause = (): ConflictException =>
  new ConflictException({
    code: 'conflict',
    message: 'A switched-off webhook can only be turned back on.',
  });
export const urlRefused = (): UnprocessableEntityException =>
  new UnprocessableEntityException({
    code: 'unprocessable',
    message: URL_REFUSED_MESSAGE,
    details: { url: URL_REFUSED_MESSAGE, rule: 'outbound_url_refused' },
    fieldErrors: { url: URL_REFUSED_MESSAGE },
  });
export const testFailed = (): ConflictException =>
  new ConflictException({
    code: 'webhook_test_failed',
    message: 'The test delivery failed, so the webhook was not turned on.',
  });
export const notFinal = (): ConflictException =>
  new ConflictException({
    code: 'webhook_delivery_not_final',
    message: 'Only a delivered or failed delivery can be sent again.',
  });

/** The constraint name of a pg error, also when drizzle wraps it (copy of timesheets.rules.ts pgConstraintOf). */
function pgConstraintOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof current !== 'object' || current === null) return undefined;
    const { constraint, cause } = current as { constraint?: unknown; cause?: unknown };
    if (typeof constraint === 'string') return constraint;
    current = cause;
  }
  return undefined;
}

export function webhookDbError(error: unknown): HttpException | undefined {
  if (error instanceof HttpException) return undefined;
  if (
    pgErrorCode(error) === '23505' &&
    pgConstraintOf(error) === 'webhook_subscriptions_tenant_org_name_unique'
  ) {
    return nameTaken();
  }
  return undefined;
}
