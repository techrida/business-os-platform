'use server';

import { randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { ReasonVersionBodySchema } from '@bos/contracts';
import { ApiError } from '@/lib/api';
import { repostJournal } from '@/lib/api-gl-journals';
import { requireStaffSession } from '@/lib/bff';

export async function repostJournalAction(
  _previous: { error?: string } | null,
  formData: FormData,
): Promise<{ error?: string } | null> {
  const rawId = formData.get('id');
  if (typeof rawId !== 'string') return { error: 'Choose a journal to repost.' };
  const id = rawId;
  const body = ReasonVersionBodySchema.safeParse({
    expectedVersion: Number(formData.get('expectedVersion')),
    reason: formData.get('reason'),
  });
  if (!body.success) return { error: 'Enter a reason of up to 500 characters.' };
  const session = await requireStaffSession(`/accounting/journals/${id}`);
  try {
    const updated = await repostJournal(session, id, body.data, randomUUID());
    redirect(`/accounting/journals/${updated.id}`);
  } catch (error) {
    if (error instanceof ApiError)
      return { error: error.message || 'The journal could not be reposted.' };
    throw error;
  }
}
