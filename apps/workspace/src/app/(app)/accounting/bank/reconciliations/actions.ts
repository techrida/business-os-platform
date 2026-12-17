'use server';

import { randomUUID } from 'node:crypto';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { keyOf, nextKey } from '@/components/p2/crm/idempotency';
import {
  excludeStatementLine,
  matchBankReconciliation,
  reopenBankReconciliation,
  startBankReconciliation,
  submitBankReconciliation,
  unmatchBankReconciliation,
} from '@/lib/api-bank-reconciliations';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { reconciliationFailure } from './_lib/failure';
import {
  parseExclude,
  parseMatch,
  parseReopen,
  parseStart,
  parseUnmatch,
  parseVersion,
} from './_lib/forms';
import type { ReconciliationFormState } from './_lib/state';

const LIST_PATH = '/accounting/bank/reconciliations';
const NO_PERMISSION = 'Your roles do not include this action.';

function detailPath(accountId: string, id: string): string {
  return `/accounting/bank/${accountId}/reconcile/${id}`;
}

function revalidate(reconciliation: { bankAccountId: string; id: string }): void {
  revalidatePath(LIST_PATH);
  revalidatePath(detailPath(reconciliation.bankAccountId, reconciliation.id));
}

async function permitted(path: string, permission: string) {
  const session = await requireStaffSession(path);
  if (!(await getPermissionCheck(session))(permission)) return null;
  return session;
}

function refused(key: string, err: unknown): ReconciliationFormState {
  const failure = reconciliationFailure(err, 'save');
  return {
    key: nextKey(err, key),
    error: failure.message,
    ...(failure.reload ? { reload: true } : {}),
  };
}

export async function startReconciliationAction(
  _prev: ReconciliationFormState,
  form: FormData,
): Promise<ReconciliationFormState> {
  const key = keyOf(form);
  const session = await permitted(LIST_PATH, 'bank.reconcile');
  if (session === null) return { key, error: NO_PERMISSION };
  const parsed = parseStart(form);
  if (!parsed.ok) return { key, errors: parsed.errors };

  let reconciliation: { id: string; bankAccountId: string };
  try {
    reconciliation = await startBankReconciliation(session, parsed.data, key);
  } catch (err) {
    return refused(key, err);
  }

  const path = detailPath(reconciliation.bankAccountId, reconciliation.id);
  revalidatePath(LIST_PATH);
  revalidatePath(path);
  redirect(path);
}

async function runReconciliationAction<
  T extends { ok: true } | { ok: false; errors: Record<string, string> },
>(
  form: FormData,
  opts: {
    permission: Parameters<typeof permitted>[1];
    parse: (form: FormData) => T;
    reloadOnParseError?: boolean;
    run: (
      session: NonNullable<Awaited<ReturnType<typeof permitted>>>,
      parsed: Extract<T, { ok: true }>,
      key: string,
    ) => Promise<{ bankAccountId: string; id: string }>;
  },
): Promise<ReconciliationFormState> {
  const key = keyOf(form);
  const session = await permitted(LIST_PATH, opts.permission);
  if (session === null) return { key, error: NO_PERMISSION };
  const parsed = opts.parse(form);
  if (!parsed.ok) {
    return opts.reloadOnParseError
      ? { key, errors: parsed.errors, reload: true }
      : { key, errors: parsed.errors };
  }
  let reconciliation: { bankAccountId: string; id: string };
  try {
    reconciliation = await opts.run(session, parsed as Extract<T, { ok: true }>, key);
  } catch (err) {
    return refused(key, err);
  }
  revalidate(reconciliation);
  return { key: randomUUID(), done: true };
}

export async function matchReconciliationAction(
  _prev: ReconciliationFormState,
  form: FormData,
): Promise<ReconciliationFormState> {
  return runReconciliationAction(form, {
    permission: 'bank.reconcile',
    parse: parseMatch,
    run: (session, parsed, key) => matchBankReconciliation(session, parsed.id, parsed.data, key),
  });
}

export async function unmatchReconciliationAction(
  _prev: ReconciliationFormState,
  form: FormData,
): Promise<ReconciliationFormState> {
  return runReconciliationAction(form, {
    permission: 'bank.reconcile',
    parse: parseUnmatch,
    run: (session, parsed, key) => unmatchBankReconciliation(session, parsed.id, parsed.data, key),
  });
}

export async function excludeStatementLineAction(
  _prev: ReconciliationFormState,
  form: FormData,
): Promise<ReconciliationFormState> {
  return runReconciliationAction(form, {
    permission: 'bank.reconcile',
    parse: parseExclude,
    run: (session, parsed, key) => excludeStatementLine(session, parsed.id, parsed.data, key),
  });
}

export async function submitReconciliationAction(
  _prev: ReconciliationFormState,
  form: FormData,
): Promise<ReconciliationFormState> {
  return runReconciliationAction(form, {
    permission: 'bank.reconcile',
    parse: parseVersion,
    reloadOnParseError: true,
    run: (session, parsed, key) =>
      submitBankReconciliation(session, parsed.id, parsed.expectedVersion, key),
  });
}

export async function reopenReconciliationAction(
  _prev: ReconciliationFormState,
  form: FormData,
): Promise<ReconciliationFormState> {
  return runReconciliationAction(form, {
    permission: 'bank.entry.confirm',
    parse: parseReopen,
    run: (session, parsed, key) => reopenBankReconciliation(session, parsed.id, parsed.data, key),
  });
}
