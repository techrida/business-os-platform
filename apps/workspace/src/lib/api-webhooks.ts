import 'server-only';

import {
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_SUBSCRIPTION_STATUSES,
  type CreateWebhookBody,
  type UpdateWebhookBody,
  type WebhookCreatedDto,
  type WebhookDeliveryDto,
  type WebhookDeliveryStatus,
  type WebhookSubscriptionDto,
  type WebhookTestResultDto,
} from '@bos/contracts';
import { z } from 'zod';

import { call, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

// Settings > Integrations > Webhooks (X-S05) on the routes of X-S04. The signing secret passes through in the
// create answer only: nothing here logs it.

export const WebhookSubscriptionSchema: z.ZodType<WebhookSubscriptionDto> = z.object({
  id: z.guid(),
  name: z.string(),
  url: z.string(),
  eventTypes: z.array(z.string()),
  status: z.enum(WEBHOOK_SUBSCRIPTION_STATUSES),
  consecutiveFailures: z.number().int(),
  disabledReason: z.string().nullable(),
  lastDelivery: z.object({ status: z.enum(WEBHOOK_DELIVERY_STATUSES), at: z.string() }).nullable(),
  version: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const WebhookCreatedSchema: z.ZodType<WebhookCreatedDto> = z.object({
  subscription: WebhookSubscriptionSchema,
  secret: z.string().regex(/^[0-9a-f]{64}$/),
});

export const WebhookTestResultSchema: z.ZodType<WebhookTestResultDto> = z.object({
  ok: z.boolean(),
  responseStatus: z.number().int().nullable(),
  error: z.string().nullable(),
  durationMs: z.number(),
});

export const WebhookDeliverySchema: z.ZodType<WebhookDeliveryDto> = z.object({
  id: z.guid(),
  subscriptionId: z.guid(),
  eventId: z.guid(),
  eventType: z.string(),
  replaySeq: z.number().int(),
  status: z.enum(WEBHOOK_DELIVERY_STATUSES),
  attempts: z.number().int(),
  nextAttemptAt: z.string().nullable(),
  responseStatus: z.number().int().nullable(),
  lastError: z.string().nullable(),
  deliveredAt: z.string().nullable(),
  createdAt: z.string(),
});

const WebhookListSchema = z.object({ items: z.array(WebhookSubscriptionSchema) });
const WebhookDeliveryPageSchema = z.object({
  items: z.array(WebhookDeliverySchema),
  total: z.number().int().min(0),
});

export interface WebhookDeliveryQuery {
  limit: number;
  offset: number;
  status?: WebhookDeliveryStatus | undefined;
}

export async function listWebhooks(session: Session): Promise<WebhookSubscriptionDto[]> {
  throw new Error('not implemented');
}

export async function createWebhook(
  session: Session,
  body: CreateWebhookBody,
  idempotencyKey: string,
): Promise<WebhookCreatedDto> {
  throw new Error('not implemented');
}

export async function updateWebhook(
  session: Session,
  id: string,
  body: UpdateWebhookBody,
  idempotencyKey: string,
): Promise<WebhookSubscriptionDto> {
  throw new Error('not implemented');
}

export async function deleteWebhook(
  session: Session,
  id: string,
  idempotencyKey: string,
): Promise<void> {
  throw new Error('not implemented');
}

export async function sendWebhookTest(session: Session, id: string): Promise<WebhookTestResultDto> {
  throw new Error('not implemented');
}

export async function listWebhookDeliveries(
  session: Session,
  id: string,
  query: WebhookDeliveryQuery,
): Promise<{ items: WebhookDeliveryDto[]; total: number }> {
  throw new Error('not implemented');
}

export async function replayWebhookDelivery(
  session: Session,
  deliveryId: string,
  idempotencyKey: string,
): Promise<WebhookDeliveryDto> {
  throw new Error('not implemented');
}
