'use server';

import { isSubscribableEventType } from '@bos/contracts';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import {
  createWebhook,
  deleteWebhook,
  replayWebhookDelivery,
  sendWebhookTest,
  updateWebhook,
} from '@/lib/api-webhooks';

import { fail, ok, type ActionState } from '../../action-state';
import { describeError } from '../../admin-errors';
import { keyOf } from '../../company-accounts/idempotency';
import { requireSection } from '../../guard';
import { WEBHOOK_EVENTS_MAX, WEBHOOK_NAME_MAX, WEBHOOK_URL_MAX } from './copy';
import type { AddWebhookState } from './state';

// The webhooks screen's Server Actions. Each re-checks the section (an action is its own request); the API still
// decides. The signing secret goes back in the state only, never in `fields`, a log line or a URL.

export async function addWebhookAction(
  _previous: AddWebhookState,
  formData: FormData,
): Promise<AddWebhookState> {
  throw new Error('not implemented');
}

export async function sendWebhookTestAction(id: string): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function pauseWebhookAction(
  id: string,
  version: number,
  idempotencyKey?: string,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function resumeWebhookAction(
  id: string,
  version: number,
  idempotencyKey?: string,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function deleteWebhookAction(
  id: string,
  idempotencyKey?: string,
): Promise<ActionState> {
  throw new Error('not implemented');
}

export async function replayDeliveryAction(
  subscriptionId: string,
  deliveryId: string,
  idempotencyKey?: string,
): Promise<ActionState> {
  throw new Error('not implemented');
}
