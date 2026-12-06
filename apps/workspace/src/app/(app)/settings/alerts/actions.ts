'use server';

import {
  ALERT_AVATAR_MAX,
  ALERT_RULES,
  ALERT_WEBHOOK_MAX,
  ErrorBodySchema,
  type UpdateAlertSettingsBody,
} from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { sendTestAlert, updateAlertSettings } from '@/lib/api-alerts';

import { describeError } from '../admin-errors';
import { fail, ok, type ActionState } from '../action-state';
import { requireSection } from '../guard';
import {
  ALERTS_PATH,
  AVATAR_FORMAT,
  BOT_NAME_REQUIRED,
  BOT_NAME_TOO_LONG,
  CHECK_FIELDS,
  MAIN_COMPANY_ONLY,
  SAVED,
  TEST_SENT,
  TEST_UNREACHABLE,
  WEBHOOK_BOTH,
  WEBHOOK_FORMAT,
} from './copy';

// Server Actions for Settings > Alerts. The section permission (admin.alerts.write) is re-checked here because
// each action is its own request, apart from the page that rendered the form.

const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
};

/**
 * The API refuses a save made from a subsidiary with a 403 whose message says to switch to the main company. That
 * sentence tells the Founder what to do, so it is shown as is; every other 403 keeps the generic permission text.
 */
function saveError(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'status' in error && error.status === 403) {
    const body = ErrorBodySchema.safeParse('body' in error ? error.body : undefined);
    if (body.success && body.data.error.message === MAIN_COMPANY_ONLY) return MAIN_COMPANY_ONLY;
  }
  return describeError(error, 'change alert settings');
}

export async function saveAlertsAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('alerts');
  const webhook = text(formData, 'webhookUrl').trim();
  const remove = formData.get('removeWebhook') === 'yes';
  const botName = text(formData, 'botName').trim();
  const botAvatarUrl = text(formData, 'botAvatarUrl').trim();
  const on = formData.getAll('on').filter((v): v is string => typeof v === 'string');
  // The webhook is never kept: the address must not travel back to the browser.
  const fields = { botName, botAvatarUrl, on: on.join(','), removeWebhook: remove ? 'yes' : '' };

  const fieldErrors: Record<string, string> = {};
  if (webhook !== '' && remove) {
    fieldErrors.webhookUrl = WEBHOOK_BOTH;
  } else if (
    webhook !== '' &&
    (!webhook.startsWith('https://') || webhook.length > ALERT_WEBHOOK_MAX)
  ) {
    fieldErrors.webhookUrl = WEBHOOK_FORMAT;
  }
  if (botName === '') fieldErrors.botName = BOT_NAME_REQUIRED;
  else if (botName.length > 80) fieldErrors.botName = BOT_NAME_TOO_LONG;
  if (
    botAvatarUrl !== '' &&
    (!botAvatarUrl.startsWith('https://') || botAvatarUrl.length > ALERT_AVATAR_MAX)
  ) {
    fieldErrors.botAvatarUrl = AVATAR_FORMAT;
  }
  if (Object.keys(fieldErrors).length > 0) {
    return { status: 'error', message: CHECK_FIELDS, fields, fieldErrors };
  }

  // A rule that is not ticked is muted. An empty webhook field with no tick leaves the saved webhook alone.
  const body: UpdateAlertSettingsBody = {
    botName,
    botAvatarUrl,
    mutedRules: ALERT_RULES.filter((rule) => !on.includes(rule)),
  };
  if (remove) body.webhookUrl = null;
  else if (webhook !== '') body.webhookUrl = webhook;

  try {
    await updateAlertSettings(session, body);
    revalidatePath(ALERTS_PATH);
    return ok(SAVED);
  } catch (error) {
    return fail(saveError(error), fields);
  }
}

export async function sendTestAlertAction(): Promise<ActionState> {
  const session = await requireSection('alerts');
  try {
    const result = await sendTestAlert(session);
    return result.ok ? ok(TEST_SENT) : fail(result.error ?? TEST_UNREACHABLE);
  } catch (error) {
    return fail(describeError(error, 'send a test alert'));
  }
}
