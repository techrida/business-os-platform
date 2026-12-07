'use server';

import { ReminderRulesSchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { isStaleSettingError, STALE_SETTING_MESSAGE } from '@/components/settings/stale-setting';
import { ApiError } from '@/lib/api';
import { putSetting } from '@/lib/api-admin';
import { requireStaffSession } from '@/lib/bff';

export interface ReminderRulesActionState {
  error?: string;
  reload?: boolean;
  done?: boolean;
  message?: string;
}

const HERE = '/receivables/reminders';
const incomplete = { error: 'This form is incomplete. Reload the page.', reload: true };

export async function saveReminderRulesAction(
  _prev: ReminderRulesActionState,
  form: FormData,
): Promise<ReminderRulesActionState> {
  const raw = form.get('rules');
  const versionText = form.get('version');
  if (typeof raw !== 'string' || typeof versionText !== 'string') return incomplete;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return incomplete;
  }
  const parsed = ReminderRulesSchema.safeParse(json);
  if (!parsed.success)
    return {
      error: 'Check the steps: each needs a whole number of days from -60 to 365, and its own day.',
    };
  const version = versionText === '' ? null : Number(versionText);
  if (version !== null && (!Number.isSafeInteger(version) || version < 1)) return incomplete;
  const session = await requireStaffSession(HERE);
  try {
    await putSetting(session, 'receivables.reminders', parsed.data, version);
    revalidatePath(HERE);
    return { done: true, message: 'Saved.' };
  } catch (err) {
    if (isStaleSettingError(err)) return { error: STALE_SETTING_MESSAGE, reload: true };
    if (err instanceof ApiError && err.status === 403)
      return { error: 'Your roles do not let you change reminder rules.' };
    return { error: 'The rules could not be saved. Try again.' };
  }
}
