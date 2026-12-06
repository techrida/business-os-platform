// Webhooks: the subscriptions an administrator adds, the signed requests Business OS sends, and their delivery log
// (unit X-S04). The receiver gets one DomainEventEnvelope as the JSON body (./events/envelope.ts).
import { z } from 'zod';

import { domainEvent, isDomainEventType } from './events/index.js';

export const WEBHOOK_SUBSCRIPTION_STATUSES = ['active', 'paused', 'disabled'] as const;
export const WEBHOOK_DELIVERY_STATUSES = ['pending', 'sending', 'delivered', 'dead'] as const;
export const WEBHOOK_SIGNATURE_HEADER = 'X-BOS-Signature';
export const WEBHOOK_EVENT_HEADER = 'X-BOS-Event';
export const WEBHOOK_DELIVERY_HEADER = 'X-BOS-Delivery';
export const WEBHOOK_TIMEOUT_MS = 10_000;
export const WEBHOOK_AUTO_DISABLE_AFTER = 20;

export type WebhookSubscriptionStatus = (typeof WEBHOOK_SUBSCRIPTION_STATUSES)[number];
export type WebhookDeliveryStatus = (typeof WEBHOOK_DELIVERY_STATUSES)[number];

/** True for a registered event type whose entry has `webhook: true`. */
export function isSubscribableEventType(type: string): boolean {
  void isDomainEventType;
  void domainEvent;
  void type;
  throw new Error('not implemented');
}

const webhookName = z.string().trim().min(1).max(120);
const webhookUrl = z.string().trim().max(2000).startsWith('https://');
const eventTypes = z
  .array(
    z.string().refine(isSubscribableEventType, {
      message: 'Unknown event type, or one a webhook cannot subscribe to',
    }),
  )
  .min(1)
  .max(50)
  .refine((list) => new Set(list).size === list.length, {
    message: 'Each event type may appear once',
  });

export const CreateWebhookBodySchema = z.strictObject({
  name: webhookName,
  url: webhookUrl,
  eventTypes,
});
export type CreateWebhookBody = z.infer<typeof CreateWebhookBodySchema>;

export const UpdateWebhookBodySchema = z
  .strictObject({
    version: z.number().int().min(1),
    name: webhookName.optional(),
    url: webhookUrl.optional(),
    eventTypes: eventTypes.optional(),
    status: z.enum(['active', 'paused']).optional(),
  })
  .refine(
    (b) =>
      b.name !== undefined ||
      b.url !== undefined ||
      b.eventTypes !== undefined ||
      b.status !== undefined,
    { message: 'Nothing to change' },
  );
export type UpdateWebhookBody = z.infer<typeof UpdateWebhookBodySchema>;

export const ListWebhookDeliveriesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
  status: z.enum(WEBHOOK_DELIVERY_STATUSES).optional(),
});
export type ListWebhookDeliveriesQuery = z.infer<typeof ListWebhookDeliveriesQuerySchema>;

export interface WebhookSubscriptionDto {
  id: string;
  name: string;
  url: string;
  eventTypes: string[];
  status: WebhookSubscriptionStatus;
  consecutiveFailures: number;
  disabledReason: string | null;
  lastDelivery: { status: WebhookDeliveryStatus; at: string } | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookCreatedDto {
  subscription: WebhookSubscriptionDto;
  /** The signing secret. Shown once. 64 hex characters. */
  secret: string;
}

export interface WebhookTestResultDto {
  ok: boolean;
  responseStatus: number | null;
  error: string | null;
  durationMs: number;
}

export interface WebhookDeliveryDto {
  id: string;
  subscriptionId: string;
  eventId: string;
  eventType: string;
  replaySeq: number;
  status: WebhookDeliveryStatus;
  attempts: number;
  nextAttemptAt: string | null;
  responseStatus: number | null;
  lastError: string | null;
  deliveredAt: string | null;
  createdAt: string;
}
