import {
  DOMAIN_EVENT_TYPES,
  domainEvent,
  isSubscribableEventType,
  type WebhookDeliveryStatus,
  type WebhookSubscriptionStatus,
} from '@bos/contracts';

type Tone = 'success' | 'warning' | 'error' | 'info';

export const SUBSCRIPTION_STATUS: Record<WebhookSubscriptionStatus, { label: string; tone: Tone }> =
  {
    active: { label: 'Active', tone: 'success' },
    paused: { label: 'Paused', tone: 'warning' },
    disabled: { label: 'Switched off', tone: 'error' },
  };

export const DELIVERY_STATUS: Record<WebhookDeliveryStatus, { label: string; tone: Tone }> = {
  pending: { label: 'Waiting', tone: 'info' },
  sending: { label: 'Sending', tone: 'info' },
  delivered: { label: 'Delivered', tone: 'success' },
  dead: { label: 'Failed', tone: 'error' },
};

export interface EventChoice {
  type: string;
  description: string;
}

/** Every event type a webhook may subscribe to, A to Z, with its one-line description. */
export function eventChoices(): EventChoice[] {
  return DOMAIN_EVENT_TYPES.filter(isSubscribableEventType).map((type) => ({
    type,
    description: domainEvent(type).description,
  }));
}
