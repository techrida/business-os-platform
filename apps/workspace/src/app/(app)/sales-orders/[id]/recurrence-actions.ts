'use server';

import { revalidatePath } from 'next/cache';

import { keyOf } from '@/components/p2/crm/idempotency';
import { ApiError, apiFetch } from '@/lib/api';
import { describeBillingFailure, keyAfterFailure } from '@/lib/api-billing';
import { apiCodeOf } from '@/lib/api-code';
import { requireStaffSession } from '@/lib/bff';

import { isGuid } from '../_lib/status';

/** What the renew and end forms get back. Types only cross this file, so the `'use server'` rule holds. */
export interface RecurrenceActionState {
  key: string;
  error?: string;
  reload?: boolean;
  errors?: { termPeriods?: string; reason?: string };
  done?: boolean;
}

const MAX_REASON = 1000;
const STALE = 'This page is out of date. Reload it and try again.';

async function bodyOf(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** Words for the refusals the recurrence routes give; anything else gets the kernel's words. */
function refused(err: unknown, key: string): RecurrenceActionState {
  const next = keyAfterFailure(err, key);
  const status = err instanceof ApiError ? err.status : 0;
  const failure = describeBillingFailure(err);
  const code = status === 409 && failure.kind !== 'in_progress' ? apiCodeOf(err) : undefined;
  if (code === 'recurrence_ended') {
    return {
      key: next,
      reload: true,
      error: 'This recurrence has ended. Reload this page to see it.',
    };
  }
  if (code === 'stale_version' || code === 'version_conflict') {
    return { key: next, reload: true, error: STALE };
  }
  return { key: next, error: failure.message, ...(failure.reload ? { reload: true } : {}) };
}

async function send(
  path: string,
  step: 'renew' | 'end',
  payload: Record<string, unknown>,
  key: string,
): Promise<RecurrenceActionState> {
  const session = await requireStaffSession(path);
  try {
    const res = await apiFetch(session, `/v1${path}/recurrence/${step}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new ApiError(
        res.status,
        `POST /v1/sales-orders/:id/recurrence/${step} failed with ${res.status}`,
        await bodyOf(res),
      );
    }
  } catch (err) {
    return refused(err, key);
  }
  revalidatePath(path);
  return { key, done: true };
}

function idAndVersion(form: FormData): { id: string; version: number } | null {
  const id = form.get('salesOrderId');
  const version = Number(form.get('expectedVersion'));
  if (typeof id !== 'string' || !isGuid(id) || !Number.isInteger(version) || version < 1) {
    return null;
  }
  return { id, version };
}

/** `POST /v1/sales-orders/:id/recurrence/renew`: add periods after the last one. */
export async function renewRecurrenceAction(
  _prev: RecurrenceActionState,
  form: FormData,
): Promise<RecurrenceActionState> {
  const key = keyOf(form);
  const target = idAndVersion(form);
  if (target === null) return { key, reload: true, error: STALE };
  const raw = form.get('termPeriods');
  const periods = typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  if (!Number.isInteger(periods) || periods < 1 || periods > 60) {
    return { key, errors: { termPeriods: 'Enter a whole number of periods from 1 to 60.' } };
  }
  return send(
    `/sales-orders/${encodeURIComponent(target.id)}`,
    'renew',
    { termPeriods: periods, expectedVersion: target.version },
    key,
  );
}

/** `POST /v1/sales-orders/:id/recurrence/end`: stop billing; periods already invoiced stay. */
export async function endRecurrenceAction(
  _prev: RecurrenceActionState,
  form: FormData,
): Promise<RecurrenceActionState> {
  const key = keyOf(form);
  const target = idAndVersion(form);
  if (target === null) return { key, reload: true, error: STALE };
  const raw = form.get('reason');
  const reason = typeof raw === 'string' ? raw.trim() : '';
  if (reason === '') return { key, errors: { reason: 'Say why the recurrence is ending.' } };
  if (reason.length > MAX_REASON) {
    return { key, errors: { reason: `Keep the reason to ${MAX_REASON} characters or fewer.` } };
  }
  return send(
    `/sales-orders/${encodeURIComponent(target.id)}`,
    'end',
    { reason, expectedVersion: target.version },
    key,
  );
}
