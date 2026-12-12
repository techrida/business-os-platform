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

const PATH = '/settings/integrations/webhooks';
const Id = z.guid();
const NameSchema = z.string().trim().min(1).max(WEBHOOK_NAME_MAX);
const UrlSchema = z.string().trim().min(1).max(WEBHOOK_URL_MAX).startsWith('https://');
const Version = z.number().int().min(1);
const NOT_FOUND = 'That webhook could not be found. Reload the page.';

/** A text field as typed; a file in its place counts as empty. */
const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

function statusOf(error: unknown): number | null {
  if (typeof error === 'object' && error !== null && 'status' in error) {
    return typeof error.status === 'number' ? error.status : null;
  }
  return null;
}

export async function addWebhookAction(
  _previous: AddWebhookState,
  formData: FormData,
): Promise<AddWebhookState> {
  const session = await requireSection('webhooks');
  const name = text(formData, 'name');
  const url = text(formData, 'url');
  const eventTypes = [...new Set(formData.getAll('eventTypes').map(String))].filter(
    isSubscribableEventType,
  );
  const fields = { name, url };

  const fieldErrors: Record<string, string> = {};
  if (name === '') fieldErrors.name = 'Enter a name.';
  else if (!NameSchema.safeParse(name).success)
    fieldErrors.name = `Keep the name to ${WEBHOOK_NAME_MAX} characters or fewer.`;
  if (url === '') fieldErrors.url = 'Enter the address to send to.';
  else if (!url.startsWith('https://')) fieldErrors.url = 'The address must start with https://.';
  else if (url.length > WEBHOOK_URL_MAX)
    fieldErrors.url = `Keep the address to ${WEBHOOK_URL_MAX} characters or fewer.`;
  if (eventTypes.length === 0) fieldErrors.eventTypes = 'Tick at least one event.';
  else if (eventTypes.length > WEBHOOK_EVENTS_MAX)
    fieldErrors.eventTypes = `Tick ${WEBHOOK_EVENTS_MAX} events or fewer.`;

  if (Object.keys(fieldErrors).length > 0) {
    return { status: 'error', message: 'Check the highlighted fields.', fields, fieldErrors };
  }

  let created;
  try {
    created = await createWebhook(
      session,
      { name, url, eventTypes },
      keyOf(formData.get('idempotencyKey')),
    );
  } catch (error) {
    const message = describeError(error, 'add webhooks');
    const status = statusOf(error);
    if (status === 422) {
      return { status: 'error', message, fields, fieldErrors: { url: message } };
    }
    if (status === 409) {
      return { status: 'error', message, fields, fieldErrors: { name: message } };
    }
    return fail(message, fields);
  }
  revalidatePath(PATH);
  return {
    status: 'ok',
    message: `Added ${created.subscription.name}.`,
    secret: created.secret,
    webhookName: created.subscription.name,
  };
}

export async function sendWebhookTestAction(id: string): Promise<ActionState> {
  const session = await requireSection('webhooks');
  if (!Id.safeParse(id).success) return fail(NOT_FOUND);

  let result;
  try {
    result = await sendWebhookTest(session, id);
  } catch (error) {
    return fail(describeError(error, 'send test deliveries'));
  }
  revalidatePath(PATH);
  if (result.ok) {
    return ok(`The test delivery was answered with ${result.responseStatus ?? 'success'}.`);
  }
  return fail(
    `The test delivery failed: ${result.error ?? (result.responseStatus === null ? 'no answer' : `answer ${result.responseStatus}`)}`,
  );
}

export async function pauseWebhookAction(
  id: string,
  version: number,
  idempotencyKey?: string,
): Promise<ActionState> {
  const session = await requireSection('webhooks');
  if (!Id.safeParse(id).success || !Version.safeParse(version).success) return fail(NOT_FOUND);

  let row;
  try {
    row = await updateWebhook(session, id, { version, status: 'paused' }, keyOf(idempotencyKey));
  } catch (error) {
    revalidatePath(PATH);
    return fail(describeError(error, 'pause webhooks'));
  }
  revalidatePath(PATH);
  return ok(`Paused ${row.name}.`);
}

export async function resumeWebhookAction(
  id: string,
  version: number,
  idempotencyKey?: string,
): Promise<ActionState> {
  const session = await requireSection('webhooks');
  if (!Id.safeParse(id).success || !Version.safeParse(version).success) return fail(NOT_FOUND);

  let row;
  try {
    row = await updateWebhook(session, id, { version, status: 'active' }, keyOf(idempotencyKey));
  } catch (error) {
    revalidatePath(PATH);
    return fail(describeError(error, 'resume webhooks'));
  }
  revalidatePath(PATH);
  return ok(`Resumed ${row.name}. The test delivery was answered.`);
}

export async function deleteWebhookAction(
  id: string,
  idempotencyKey?: string,
): Promise<ActionState> {
  const session = await requireSection('webhooks');
  if (!Id.safeParse(id).success) return fail(NOT_FOUND);

  try {
    await deleteWebhook(session, id, keyOf(idempotencyKey));
  } catch (error) {
    revalidatePath(PATH);
    return fail(describeError(error, 'delete webhooks'));
  }
  revalidatePath(PATH);
  return ok('Webhook deleted.');
}

export async function replayDeliveryAction(
  subscriptionId: string,
  deliveryId: string,
  idempotencyKey?: string,
): Promise<ActionState> {
  const session = await requireSection('webhooks');
  if (!Id.safeParse(subscriptionId).success || !Id.safeParse(deliveryId).success) {
    return fail('That delivery could not be found. Reload the page.');
  }

  try {
    await replayWebhookDelivery(session, deliveryId, keyOf(idempotencyKey));
  } catch (error) {
    revalidatePath(`${PATH}/${subscriptionId}`);
    return fail(describeError(error, 'replay webhook deliveries'));
  }
  revalidatePath(`${PATH}/${subscriptionId}`);
  return ok('Sent again. The new delivery is at the top of the list.');
}
