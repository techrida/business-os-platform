import { CreateOpeningJournalBodySchema, type CreateOpeningJournalBody } from '@bos/contracts';
import { z } from 'zod';

const text = (form: FormData, name: string): string => {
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

export function parseOpeningJournal(
  form: FormData,
): { ok: true; data: CreateOpeningJournalBody } | { ok: false; errors: Record<string, string> } {
  const indexes = lineIndexes(form);
  const rows = indexes
    .map((i) => ({
      i,
      glAccountId: text(form, `line:${i}:glAccountId`).trim(),
      side: text(form, `line:${i}:side`).trim(),
      amount: text(form, `line:${i}:amount`).trim(),
    }))
    .filter((line) => !(line.glAccountId === '' && line.amount === ''));
  const lines = rows.map((line) => ({
    glAccountId: line.glAccountId,
    side: line.side,
    currency: 'NPR' as const,
    amount: line.amount,
    fxRate: '1',
  }));
  const parsed = CreateOpeningJournalBodySchema.safeParse({
    memo: text(form, 'memo').trim(),
    lines,
  });
  if (parsed.success) return { ok: true, data: parsed.data };

  const errors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const [root, index, field] = issue.path;
    if (root === 'memo') errors.memo = 'Enter a memo of up to 500 characters.';
    else if (root === 'lines' && typeof index === 'number' && field === 'glAccountId') {
      errors[`line:${rows[index]?.i ?? index}:glAccountId`] = 'Choose an account.';
    } else if (root === 'lines' && typeof index === 'number' && field === 'amount') {
      errors[`line:${rows[index]?.i ?? index}:amount`] = 'Enter an amount above zero.';
    } else if (
      root === 'lines' &&
      (issue.message.includes('at least 2') || issue.message.includes('too small'))
    ) {
      errors.lines = 'Enter at least two lines.';
    }
  }
  if (lines.length < 2) errors.lines = 'Enter at least two lines.';
  return { ok: false, errors };
}

export function parseIdVersion(
  form: FormData,
):
  | { ok: true; id: string; expectedVersion: number }
  | { ok: false; errors: Record<string, string> } {
  const id = text(form, 'id').trim();
  const version = Number(text(form, 'expectedVersion'));
  if (!z.guid().safeParse(id).success || !Number.isInteger(version) || version < 1) {
    return { ok: false, errors: { form: 'Reload this journal and try again.' } };
  }
  return { ok: true, id, expectedVersion: version };
}

export function parseId(
  form: FormData,
): { ok: true; id: string } | { ok: false; errors: Record<string, string> } {
  const id = text(form, 'id').trim();
  return z.guid().safeParse(id).success
    ? { ok: true, id }
    : { ok: false, errors: { form: 'Reload this page and try again.' } };
}
