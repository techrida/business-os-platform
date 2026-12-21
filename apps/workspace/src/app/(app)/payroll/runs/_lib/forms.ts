import {
  CreatePayrollRunBodySchema,
  PAYROLL_RUN_KINDS,
  type CreatePayrollRunBody,
} from '@bos/contracts';
import { z } from 'zod';

export function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

export function version(form: FormData): number | null {
  const raw = text(form, 'expectedVersion').trim();
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
}

export function parseCreateRunForm(
  form: FormData,
): { ok: true; data: CreatePayrollRunBody } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const fiscalPeriodId = text(form, 'fiscalPeriodId').trim();
  if (!z.guid().safeParse(fiscalPeriodId).success) errors.fiscalPeriodId = 'Choose a month.';
  const kind = text(form, 'kind').trim();
  if (!(PAYROLL_RUN_KINDS as readonly string[]).includes(kind)) {
    errors.kind = 'Choose the kind of run.';
  }
  const parsed = CreatePayrollRunBodySchema.safeParse({
    fiscalPeriodId,
    kind,
    isTrial: form.get('isTrial') === 'on',
  });
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const key = issue.path.map(String).join('.') || 'form';
      if (!errors[key]) errors[key] = 'Choose a valid value.';
    }
  }
  if (Object.keys(errors).length > 0 || !parsed.success) return { ok: false, errors };
  return { ok: true, data: parsed.data };
}

export function parseVersionForm(
  form: FormData,
):
  | { ok: true; id: string; expectedVersion: number }
  | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const id = text(form, 'id').trim();
  if (!z.guid().safeParse(id).success) {
    errors.id = 'This form is incomplete. Reload the page and try again.';
  }
  const expectedVersion = version(form);
  if (expectedVersion === null) {
    errors.expectedVersion = 'This form is incomplete. Reload the page and try again.';
  }
  if (Object.keys(errors).length > 0 || expectedVersion === null) return { ok: false, errors };
  return { ok: true, id, expectedVersion };
}

export function parseReasonForm(
  form: FormData,
):
  | { ok: true; id: string; expectedVersion: number; reason: string }
  | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const id = text(form, 'id').trim();
  if (!z.guid().safeParse(id).success) {
    errors.id = 'This form is incomplete. Reload the page and try again.';
  }
  const expectedVersion = version(form);
  if (expectedVersion === null) {
    errors.expectedVersion = 'This form is incomplete. Reload the page and try again.';
  }
  const reason = text(form, 'reason').trim();
  if (reason === '' || reason.length > 500) {
    errors.reason = 'Give a reason of up to 500 characters.';
  }
  if (Object.keys(errors).length > 0 || expectedVersion === null) return { ok: false, errors };
  return { ok: true, id, expectedVersion, reason };
}
