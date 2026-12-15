'use server';

import { randomUUID } from 'node:crypto';

import { StartStockValuationBodySchema } from '@bos/contracts';
import { revalidatePath } from 'next/cache';

import { keyOf, nextKey } from '@/components/p2/crm/idempotency';
import { getPermissionCheck } from '@/lib/live-permissions';
import { requireSection } from '../guard';
import { startStockValuation } from '@/lib/api-gl-stock-valuation';
import { stockValuationFailure } from './_lib/failure';
import type { StockValuationFormState } from './_lib/state';

export async function startStockValuationAction(
  _previous: StockValuationFormState,
  form: FormData,
): Promise<StockValuationFormState> {
  const session = await requireSection('stock-valuation');
  const key = keyOf(form);
  if (!(await getPermissionCheck(session))('gl.books.manage')) {
    return { key, error: 'Your roles do not include setting the stock valuation date.' };
  }

  const parsed = StartStockValuationBodySchema.safeParse({
    expectedVersion: Number(form.get('expectedVersion')),
    startDate: form.get('startDate'),
  });
  if (!parsed.success) {
    if (parsed.error.issues.some((issue) => issue.path[0] === 'startDate')) {
      return { key, errors: { startDate: 'Choose the start date.' } };
    }
    return { key, error: 'Reload the page and try again.' };
  }
  if (form.get('confirm') !== 'on') {
    return { key, errors: { confirm: 'Confirm that the date cannot be changed.' } };
  }

  try {
    await startStockValuation(session, parsed.data, key);
  } catch (err) {
    const failure = stockValuationFailure(err);
    return { key: nextKey(err, key), error: failure.message, reload: failure.reload };
  }

  revalidatePath('/settings/stock-valuation');
  return { key: randomUUID(), done: true };
}
