import {
  CreateFiscalYearBodySchema,
  HardClosePeriodBodySchema,
  ReopenPeriodBodySchema,
  SetPeriodPolicyBodySchema,
} from '@bos/contracts';
import { z } from 'zod';

type Result<T> = { ok: true; data: T } | { ok: false; errors: Record<string, string> };

const text = (form: FormData, key: string) => {
  const value = form.get(key);
  return typeof value === 'string' ? value : '';
};

const messages: Record<string, string> = {
  fiscalYear: 'Choose a fiscal year formatted like 2082/83.',
  reason: 'Give a reason of up to 500 characters.',
  soleEligibleReason: 'Keep the reason under 500 characters.',
};

function parse<T>(schema: z.ZodType<T>, value: unknown): Result<T> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return { ok: true, data: parsed.data };
  const errors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const name = String(issue.path[0] ?? 'form');
    errors[name] = messages[name] ?? issue.message;
  }
  return { ok: false, errors };
}

export function parseCreateFiscalYear(form: FormData) {
  return parse(CreateFiscalYearBodySchema, {
    fiscalYear: text(form, 'fiscalYear').trim(),
  });
}

export function parsePeriodVersion(form: FormData) {
  return parse(z.object({ id: z.guid(), expectedVersion: z.number().int().min(1) }), {
    id: text(form, 'id'),
    expectedVersion: Number(text(form, 'expectedVersion')),
  });
}

export function parseReopenPeriod(form: FormData) {
  const record = parsePeriodVersion(form);
  if (!record.ok) return record;
  const parsed = parse(ReopenPeriodBodySchema, {
    expectedVersion: record.data.expectedVersion,
    reason: text(form, 'reason'),
  });
  return parsed.ok ? { ...parsed, id: record.data.id } : parsed;
}

export function parseHardClosePeriod(form: FormData) {
  const record = parsePeriodVersion(form);
  if (!record.ok) return record;
  const soleRaw = text(form, 'soleEligibleReason').trim();
  const parsed = parse(HardClosePeriodBodySchema, {
    expectedVersion: record.data.expectedVersion,
    ...(soleRaw ? { soleEligibleReason: soleRaw } : {}),
  });
  return parsed.ok ? { ...parsed, id: record.data.id } : parsed;
}

export function parseSetPeriodPolicy(form: FormData) {
  return parse(SetPeriodPolicyBodySchema, {
    expectedVersion: Number(text(form, 'expectedVersion')),
    lateDatePolicy: text(form, 'lateDatePolicy'),
  });
}
