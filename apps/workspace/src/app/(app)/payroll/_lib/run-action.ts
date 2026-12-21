import { randomUUID } from 'node:crypto';

import { revalidatePath } from 'next/cache';

import { keyOf, nextKey } from '@/components/p2/crm/idempotency';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import type { Session } from '@/lib/session';

export interface PayrollActionState {
  key: string;
  done?: true;
  error?: string;
  errors?: Record<string, string>;
  reload?: true;
}

export async function runPayrollAction<
  T extends { ok: true } | { ok: false; errors: Record<string, string> },
>(
  form: FormData,
  opts: {
    sessionPath: string;
    permissions: readonly string[];
    forbiddenMessage: string;
    parse: (form: FormData) => T;
    validate?: (parsed: Extract<T, { ok: true }>, key: string) => PayrollActionState | null;
    run: (session: Session, parsed: Extract<T, { ok: true }>, key: string) => Promise<unknown>;
    failure: (err: unknown) => { message: string; reload?: boolean };
    revalidate: (parsed: Extract<T, { ok: true }>) => readonly string[];
  },
): Promise<PayrollActionState> {
  const key = keyOf(form);
  const session = await requireStaffSession(opts.sessionPath);
  const allowed = await getPermissionCheck(session);
  if (!opts.permissions.every((permission) => allowed(permission))) {
    return { key, error: opts.forbiddenMessage };
  }
  const parsed = opts.parse(form);
  if (!parsed.ok) return { key, errors: parsed.errors };
  const okParsed = parsed as Extract<T, { ok: true }>;
  const extraFailure = opts.validate?.(okParsed, key);
  if (extraFailure) return extraFailure;
  try {
    await opts.run(session, okParsed, key);
  } catch (err) {
    const f = opts.failure(err);
    return { key: nextKey(err, key), error: f.message, ...(f.reload ? { reload: true } : {}) };
  }
  for (const path of opts.revalidate(okParsed)) revalidatePath(path);
  return { key: randomUUID(), done: true };
}
