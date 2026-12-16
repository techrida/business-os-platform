import {
  PeriodCloseItemKeySchema,
  SignCloseItemBodySchema,
  VersionBodySchema,
  WaiveCloseItemBodySchema,
} from '@bos/contracts';
import { z } from 'zod';

type Result<T> = { ok: true; data: T } | { ok: false; errors: Record<string, string> };

const text = (form: FormData, key: string) => {
  const value = form.get(key);
  return typeof value === 'string' ? value : '';
};

const periodIdSchema = z.guid();
const versionSchema = z.number().int().min(1);

function parseIntField(form: FormData, field: string): number {
  const raw = text(form, field).trim();
  return raw === '' ? NaN : Number(raw);
}

function parse<T>(
  schema: z.ZodType<T>,
  value: unknown,
  messages: Record<string, string>,
): Result<T> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return { ok: true, data: parsed.data };
  const errors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const name = String(issue.path[0] ?? 'form');
    errors[name] = messages[name] ?? issue.message;
  }
  return { ok: false, errors };
}

function parseTarget(form: FormData, messages: Record<string, string>) {
  const keyParsed = PeriodCloseItemKeySchema.safeParse(text(form, 'key'));
  if (!keyParsed.success) {
    return { ok: false as const, errors: { key: 'Choose a checklist item.' } };
  }
  const idParsed = periodIdSchema.safeParse(text(form, 'periodId'));
  if (!idParsed.success) {
    return { ok: false as const, errors: { periodId: 'Choose a period.' } };
  }
  const version = parseIntField(form, 'expectedVersion');
  if (!versionSchema.safeParse(version).success) {
    return {
      ok: false as const,
      errors: { expectedVersion: 'Reload the checklist and try again.' },
    };
  }
  return { ok: true as const, data: { periodId: idParsed.data, key: keyParsed.data, version } };
}

export function parseSignForm(form: FormData) {
  const target = parseTarget(form, {});
  if (!target.ok) return target;
  const rawNote = text(form, 'note').trim();
  const noteMessages = { note: 'Keep the note under 500 characters.' };
  const body = {
    expectedVersion: target.data.version,
    ...(rawNote === '' ? {} : { note: rawNote }),
  };
  const parsed = parse(SignCloseItemBodySchema, body, noteMessages);
  if (!parsed.ok) return parsed;
  return {
    ok: true as const,
    data: { periodId: target.data.periodId, key: target.data.key, body: parsed.data },
  };
}

export function parseWaiveForm(form: FormData) {
  const target = parseTarget(form, {});
  if (!target.ok) return target;
  const noteMessages = { note: 'Give the reason for the waiver, up to 500 characters.' };
  const parsed = parse(
    WaiveCloseItemBodySchema,
    { expectedVersion: target.data.version, note: text(form, 'note') },
    noteMessages,
  );
  if (!parsed.ok) return parsed;
  return {
    ok: true as const,
    data: { periodId: target.data.periodId, key: target.data.key, body: parsed.data },
  };
}

export function parseYearCloseForm(form: FormData) {
  const messages = {
    yearId: 'Choose a fiscal year.',
    periodId: 'Choose a period.',
    expectedVersion: 'Reload the page and try again.',
  };
  const yearId = periodIdSchema.safeParse(text(form, 'yearId'));
  const periodId = periodIdSchema.safeParse(text(form, 'periodId'));
  const version = parseIntField(form, 'expectedVersion');
  if (!yearId.success) return { ok: false as const, errors: { yearId: messages.yearId } };
  if (!periodId.success) return { ok: false as const, errors: { periodId: messages.periodId } };
  const parsed = parse(VersionBodySchema, { expectedVersion: version }, messages);
  if (!parsed.ok) return parsed;
  return {
    ok: true as const,
    data: { yearId: yearId.data, periodId: periodId.data, body: parsed.data },
  };
}
