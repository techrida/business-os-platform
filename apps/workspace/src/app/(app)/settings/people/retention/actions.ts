'use server';

import { RetentionDataClassSchema, retentionSettingKey } from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { isStaleSettingError, STALE_SETTING_MESSAGE } from '@/components/settings/stale-setting';
import { putSetting } from '@/lib/api-admin';

import { fail, ok, type ActionState } from '../../action-state';
import { describeError } from '../../admin-errors';
import { requireSection } from '../../guard';

const BAD_MONTHS = 'Enter a whole number of months from 1 to 600, or leave it empty.';

/** A text field's value; a missing field or a file reads as empty. */
const text = (value: FormDataEntryValue | null): string => (typeof value === 'string' ? value : '');

/**
 * Saves one data class's retention period. An empty field clears it ("Retention not set"), so
 * nothing of that class is purged. The guard redirects (throws), so it stays outside the try block.
 */
export async function saveRetentionAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const session = await requireSection('people.retention');
  const parsedClass = RetentionDataClassSchema.safeParse(formData.get('dataClass'));
  if (!parsedClass.success) return fail('Unknown data class.');
  // Only a months field that was sent and is empty clears the period; a post without one changes nothing.
  const sentMonths = formData.get('months');
  if (typeof sentMonths !== 'string') return fail(BAD_MONTHS);
  const rawMonths = sentMonths.trim();
  let months: number | null = null;
  if (rawMonths !== '') {
    months = Number(rawMonths);
    if (!Number.isInteger(months) || months < 1 || months > 600) {
      return fail(BAD_MONTHS, {
        months: rawMonths,
      });
    }
  }
  const rawVersion = text(formData.get('expectedVersion'));
  const expectedVersion = rawVersion === '' ? null : Number(rawVersion);
  try {
    await putSetting(session, retentionSettingKey(parsedClass.data), months, expectedVersion);
  } catch (error) {
    if (isStaleSettingError(error)) {
      return { status: 'error', message: STALE_SETTING_MESSAGE, stale: true };
    }
    return fail(describeError(error, 'change the retention period'), { months: rawMonths });
  }
  revalidatePath('/settings/people/retention');
  return ok(
    months === null ? 'Retention cleared. Nothing will be removed.' : 'Retention period saved.',
  );
}
