import {
  ExcludeStatementLineBodySchema,
  MatchBodySchema,
  ReopenReconciliationBodySchema,
  StartBankReconciliationBodySchema,
  UnmatchBodySchema,
  type ExcludeStatementLineBody,
  type MatchBody,
  type ReopenReconciliationBody,
  type StartBankReconciliationBody,
  type UnmatchBody,
} from '@bos/contracts';
import { z } from 'zod';

type Result<T> = { ok: true; data: T } | { ok: false; errors: Record<string, string> };

const idSchema = z.guid();
const versionSchema = z.number().int().min(1);

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function version(
  form: FormData,
):
  | { ok: true; id: string; expectedVersion: number }
  | { ok: false; errors: Record<string, string> } {
  const id = idSchema.safeParse(text(form, 'id'));
  const expectedVersion = versionSchema.safeParse(Number(text(form, 'expectedVersion')));
  const errors: Record<string, string> = {};
  if (!id.success) errors.id = 'This form is out of date.';
  if (!expectedVersion.success) errors.expectedVersion = 'This form is out of date.';
  return id.success && expectedVersion.success
    ? { ok: true, id: id.data, expectedVersion: expectedVersion.data }
    : { ok: false, errors };
}

function schemaErrors(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
  overrides: Record<string, string>,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const issue of issues) {
    const field = String(issue.path[0] ?? 'form');
    errors[field] ??= overrides[field] ?? issue.message;
  }
  return errors;
}

export function parseStart(form: FormData): Result<StartBankReconciliationBody> {
  const candidate = {
    bankAccountId: text(form, 'bankAccountId'),
    asOfDate: text(form, 'asOfDate'),
    statementBalance: text(form, 'statementBalance'),
  };
  const parsed = StartBankReconciliationBodySchema.safeParse(candidate);
  return parsed.success
    ? { ok: true, data: parsed.data }
    : {
        ok: false,
        errors: schemaErrors(parsed.error.issues, {
          bankAccountId: 'Choose a bank account.',
          asOfDate: 'Choose the statement date.',
          statementBalance: 'Enter the statement balance, for example 125000.50.',
        }),
      };
}

export function parseMatch(
  form: FormData,
): { ok: true; id: string; data: MatchBody } | { ok: false; errors: Record<string, string> } {
  const base = version(form);
  if (!base.ok) return base;
  const statementLineIds = form
    .getAll('statementLineIds')
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim());
  const journalLineIds = form
    .getAll('journalLineIds')
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim());
  if (statementLineIds.length === 0 || journalLineIds.length === 0) {
    return {
      ok: false,
      errors: { statementLineIds: 'Tick at least one line on each side.' },
    };
  }
  const parsed = MatchBodySchema.safeParse({
    expectedVersion: base.expectedVersion,
    statementLineIds,
    journalLineIds,
  });
  return parsed.success
    ? { ok: true, id: base.id, data: parsed.data }
    : {
        ok: false,
        errors: schemaErrors(parsed.error.issues, {
          statementLineIds: 'Tick at least one line on each side.',
          journalLineIds: 'Tick at least one line on each side.',
        }),
      };
}

export function parseUnmatch(
  form: FormData,
): { ok: true; id: string; data: UnmatchBody } | { ok: false; errors: Record<string, string> } {
  const base = version(form);
  if (!base.ok) return base;
  const parsed = UnmatchBodySchema.safeParse({
    expectedVersion: base.expectedVersion,
    groupId: text(form, 'groupId'),
  });
  return parsed.success
    ? { ok: true, id: base.id, data: parsed.data }
    : { ok: false, errors: schemaErrors(parsed.error.issues, {}) };
}

export function parseExclude(
  form: FormData,
):
  | { ok: true; id: string; data: ExcludeStatementLineBody }
  | { ok: false; errors: Record<string, string> } {
  const base = version(form);
  if (!base.ok) return base;
  const parsed = ExcludeStatementLineBodySchema.safeParse({
    expectedVersion: base.expectedVersion,
    statementLineId: text(form, 'statementLineId'),
    reason: text(form, 'reason'),
  });
  return parsed.success
    ? { ok: true, id: base.id, data: parsed.data }
    : {
        ok: false,
        errors: schemaErrors(parsed.error.issues, { reason: 'Give a reason.' }),
      };
}

export function parseVersion(
  form: FormData,
):
  | { ok: true; id: string; expectedVersion: number }
  | { ok: false; errors: Record<string, string> } {
  return version(form);
}

export function parseReopen(
  form: FormData,
):
  | { ok: true; id: string; data: ReopenReconciliationBody }
  | { ok: false; errors: Record<string, string> } {
  const base = version(form);
  if (!base.ok) return base;
  const parsed = ReopenReconciliationBodySchema.safeParse({
    expectedVersion: base.expectedVersion,
    reason: text(form, 'reason'),
  });
  return parsed.success
    ? { ok: true, id: base.id, data: parsed.data }
    : { ok: false, errors: schemaErrors(parsed.error.issues, { reason: 'Give a reason.' }) };
}
