import {
  CreateManualJournalBodySchema,
  ReverseManualJournalBodySchema,
  UpdateManualJournalBodySchema,
  type CreateManualJournalBody,
  type Currency,
  type ManualJournalDetailDto,
  type ReverseManualJournalBody,
  type UpdateManualJournalBody,
} from '@bos/contracts';
import { Dec, toNpr } from '@bos/money-rules';

export const MAX_LINES = 200;
export type FieldErrors = Record<string, string>;

const str = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
};

const lineIndexes = (form: FormData): number[] => {
  const indexes = new Set<number>();
  for (const name of form.keys()) {
    const match = /^line:(\d{1,3}):/.exec(name);
    if (match?.[1] !== undefined) indexes.add(Number(match[1]));
  }
  return [...indexes].sort((a, b) => a - b);
};

function lineValues(form: FormData) {
  return lineIndexes(form)
    .map((i) => ({
      i,
      glAccountId: str(form, `line:${i}:glAccountId`).trim(),
      side: str(form, `line:${i}:side`).trim(),
      currency: str(form, `line:${i}:currency`).trim(),
      amount: str(form, `line:${i}:amount`).trim(),
      fxRate: str(form, `line:${i}:fxRate`).trim(),
      customerPartyId: str(form, `line:${i}:customerPartyId`).trim(),
      vendorPartyId: str(form, `line:${i}:vendorPartyId`).trim(),
      partyId: str(form, `line:${i}:partyId`).trim(),
      partyType: str(form, `line:${i}:partyType`).trim(),
      memo: str(form, `line:${i}:memo`).trim(),
    }))
    .filter((line) => !(line.glAccountId === '' && line.amount === ''));
}

function issueField(
  path: readonly PropertyKey[],
  message: string,
  lineIndexMap: readonly number[],
): string {
  if (path[0] !== 'lines') return String(path[0] ?? 'form');
  if (typeof path[1] !== 'number') return 'lines';
  const index = lineIndexMap[path[1]] ?? path[1];
  const field = path[2];
  if (field === undefined) return 'lines';
  const mapped = field === 'customerPartyId' || field === 'vendorPartyId' ? 'partyId' : field;
  if (mapped === 'glAccountId') return `line:${index}:glAccountId`;
  if (mapped === 'amount') return `line:${index}:amount`;
  return `line:${index}:${String(mapped)}`;
}

function errorsFromIssues(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
  lineIndexMap: readonly number[] = [],
): FieldErrors {
  const errors: FieldErrors = {};
  for (const issue of issues) {
    const key = issueField(issue.path, issue.message, lineIndexMap);
    if (key === 'accountingDate') errors[key] = 'Choose the journal date.';
    else if (key === 'memo') errors[key] = 'Enter a memo of up to 500 characters.';
    else if (key.endsWith(':glAccountId')) errors[key] = 'Choose an account.';
    else if (key.endsWith(':amount')) errors[key] = 'Enter an amount above zero.';
    else if (key === 'lines' && issue.message.includes('at least 2')) {
      errors.lines = 'Enter at least two lines.';
    } else errors[key] ??= issue.message;
  }
  return errors;
}

function candidateFromForm(form: FormData) {
  const rows = lineValues(form);
  const lines = rows.map((line) => {
    const party = line.partyId;
    const partyType = line.partyType;
    return {
      glAccountId: line.glAccountId,
      side: line.side,
      currency: line.currency,
      amount: line.amount,
      fxRate: line.currency === 'NPR' ? '1' : line.fxRate,
      ...(party !== '' && partyType === 'customer' ? { customerPartyId: party } : {}),
      ...(party !== '' && partyType === 'vendor' ? { vendorPartyId: party } : {}),
      ...(line.memo !== '' ? { memo: line.memo } : {}),
    };
  });
  return {
    body: {
      kind: str(form, 'kind').trim(),
      accountingDate: str(form, 'accountingDate').trim(),
      memo: str(form, 'memo').trim(),
      ...(str(form, 'autoReverseOn').trim() !== ''
        ? { autoReverseOn: str(form, 'autoReverseOn').trim() }
        : {}),
      lines,
    },
    lineIndexMap: rows.map((line) => line.i),
    partyErrors: rows.reduce<FieldErrors>((errors, line) => {
      if (line.partyId !== '' && line.partyType !== 'customer' && line.partyType !== 'vendor') {
        errors[`line:${line.i}:partyType`] = 'Choose Customer or Vendor.';
      }
      if (str(form, `line:${line.i}:isControl`) === 'true' && line.partyId === '') {
        errors[`line:${line.i}:partyId`] = 'Enter the customer or vendor id.';
      }
      return errors;
    }, {}),
  };
}

export function parseManualJournal(
  form: FormData,
): { ok: true; data: CreateManualJournalBody } | { ok: false; errors: FieldErrors } {
  const { body, lineIndexMap, partyErrors } = candidateFromForm(form);
  if (Object.keys(partyErrors).length > 0) return { ok: false, errors: partyErrors };
  const parsed = CreateManualJournalBodySchema.safeParse(body);
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, errors: errorsFromIssues(parsed.error.issues, lineIndexMap) };
}

export function parseUpdateManualJournal(
  form: FormData,
): { ok: true; id: string; data: UpdateManualJournalBody } | { ok: false; errors: FieldErrors } {
  const id = str(form, 'id').trim();
  const expectedVersion = Number(str(form, 'expectedVersion'));
  const { body, lineIndexMap, partyErrors } = candidateFromForm(form);
  if (Object.keys(partyErrors).length > 0) return { ok: false, errors: partyErrors };
  const parsed = UpdateManualJournalBodySchema.safeParse({
    expectedVersion,
    journal: body,
  });
  if (!parsed.success || id === '') {
    const errors = parsed.success ? {} : errorsFromIssues(parsed.error.issues, lineIndexMap);
    if (id === '') errors.id = 'Reload this journal and try again.';
    return { ok: false, errors };
  }
  return { ok: true, id, data: parsed.data };
}

export function parseVersionAction(
  form: FormData,
): { ok: true; id: string; expectedVersion: number } | { ok: false; errors: FieldErrors } {
  const id = str(form, 'id').trim();
  const expectedVersion = Number(str(form, 'expectedVersion'));
  if (id === '' || !Number.isInteger(expectedVersion) || expectedVersion < 1) {
    return { ok: false, errors: { form: 'Reload this journal and try again.' } };
  }
  return { ok: true, id, expectedVersion };
}

export function parseReverse(
  form: FormData,
): { ok: true; id: string; data: ReverseManualJournalBody } | { ok: false; errors: FieldErrors } {
  const id = str(form, 'id').trim();
  const parsed = ReverseManualJournalBodySchema.safeParse({
    expectedVersion: Number(str(form, 'expectedVersion')),
    accountingDate: str(form, 'accountingDate').trim(),
    reason: str(form, 'reason').trim(),
  });
  if (!parsed.success || id === '') {
    const errors = parsed.success ? {} : errorsFromIssues(parsed.error.issues);
    if (id === '') errors.id = 'Reload this journal and try again.';
    return { ok: false, errors };
  }
  return { ok: true, id, data: parsed.data };
}

export function formTotals(
  lines: readonly { side: string; amount: string; fxRate: string; currency: string }[],
): { debitNpr: string; creditNpr: string; differenceNpr: string } {
  let debit = new Dec(0);
  let credit = new Dec(0);
  for (const line of lines) {
    try {
      const npr = toNpr(
        new Dec(line.amount),
        line.currency as Currency,
        line.currency === 'NPR' ? '1' : line.fxRate,
      );
      if (line.side === 'debit') debit = debit.plus(npr);
      if (line.side === 'credit') credit = credit.plus(npr);
    } catch {
      // Invalid or incomplete rows display as zero until their values can be parsed.
    }
  }
  return {
    debitNpr: debit.toFixed(2),
    creditNpr: credit.toFixed(2),
    differenceNpr: debit.minus(credit).toFixed(2),
  };
}

export function valuesFromJournal(journal: ManualJournalDetailDto) {
  return {
    kind: journal.kind,
    accountingDate: journal.accountingDate,
    memo: journal.memo,
    autoReverseOn: journal.autoReverseOn ?? '',
    lines: journal.lines.map((line) => ({
      glAccountId: line.glAccountId,
      side: line.side,
      currency: line.currency,
      amount: line.amount,
      fxRate: line.fxRate,
      partyId: line.customerPartyId ?? line.vendorPartyId ?? '',
      partyType:
        line.customerPartyId !== null ? 'customer' : line.vendorPartyId !== null ? 'vendor' : '',
      memo: line.memo ?? '',
    })),
  };
}
