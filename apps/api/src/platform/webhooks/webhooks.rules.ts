// Webhook rules (unit X-S04): backoff, error text, status changes, DTOs, the envelope and the error makers.
// Pure functions: no database, no network.
import {
  ConflictException,
  type HttpException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

import type {
  WebhookDeliveryDto,
  WebhookDeliveryStatus,
  WebhookSubscriptionDto,
  WebhookSubscriptionStatus,
} from '@bos/contracts';
import type { webhookDeliveries, webhookSubscriptions } from '@bos/db';

export type WebhookSubscriptionRow = typeof webhookSubscriptions.$inferSelect;
export type WebhookDeliveryRow = typeof webhookDeliveries.$inferSelect;
export type StatusChange = 'none' | 'pause' | 'resume';

export const URL_REFUSED_MESSAGE =
  'This address cannot be used. Use a public https address that Business OS can reach.';

export function webhookBackoffMinutes(failures: number): number {
  void failures;
  throw new Error('not implemented');
}

export function cutLastError(text: string): string {
  void text;
  throw new Error('not implemented');
}

export function answerError(status: number, bodyText: string): string {
  void status;
  void bodyText;
  throw new Error('not implemented');
}

export function describeDeliveryFailure(error: unknown): string {
  void error;
  throw new Error('not implemented');
}

export function statusChange(
  from: WebhookSubscriptionStatus,
  to: 'active' | 'paused' | undefined,
): StatusChange {
  void from;
  void to;
  throw new Error('not implemented');
}

export function subscriptionDto(
  row: WebhookSubscriptionRow,
  lastDelivery: { status: WebhookDeliveryStatus; at: Date } | null,
): WebhookSubscriptionDto {
  void row;
  void lastDelivery;
  throw new Error('not implemented');
}

export function deliveryDto(row: WebhookDeliveryRow, eventType: string): WebhookDeliveryDto {
  void row;
  void eventType;
  throw new Error('not implemented');
}

export function envelopeBody(event: {
  id: string;
  type: string;
  typeVersion: number;
  occurredAt: Date;
  entityType: string;
  entityId: string;
  payload: unknown;
}): string {
  void event;
  throw new Error('not implemented');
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

export function webhookDbError(error: unknown): HttpException | undefined {
  void error;
  throw new Error('not implemented');
}
