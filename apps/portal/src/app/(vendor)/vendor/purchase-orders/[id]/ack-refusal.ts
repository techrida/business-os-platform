import { randomUUID } from 'node:crypto';

import { ApiError } from '@/lib/api';

import { codeOf } from '../../_upload/action-kit';

import type { AckFormState } from './actions';

/**
 * Our words for the refusals of an answer that are about the order, not the form (unit S07). The in-progress 409
 * shares the code `conflict` and is told apart by its message; it returns undefined so `failed` keeps the key.
 */
export function ackRefusal(err: unknown, _key: string): AckFormState | undefined {
  if (!(err instanceof ApiError) || err.status !== 409) return undefined;
  const code = codeOf(err);
  if (code === 'version_superseded') {
    return { key: randomUUID(), error: 'This order changed. Please answer again.', reload: true };
  }
  if (code === 'invalid_transition') {
    return { key: randomUUID(), error: 'This purchase order can no longer be answered.' };
  }
  if (code === 'conflict') {
    const message = (err.body as { error?: { message?: unknown } } | null | undefined)?.error
      ?.message;
    if (typeof message === 'string' && /idempotency-key/i.test(message)) return undefined;
    return {
      key: randomUUID(),
      error: 'This order version was already answered. Reload the page to see the answer.',
      reload: true,
    };
  }
  return undefined;
}
