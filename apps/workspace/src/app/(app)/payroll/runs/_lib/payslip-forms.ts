import {
  PublishPayslipsBodySchema,
  UnpublishPayslipsBodySchema,
  type PublishPayslipsBody,
  type UnpublishPayslipsBody,
} from '@bos/contracts';
import { z } from 'zod';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

function version(form: FormData): number | null {
  const raw = text(form, 'expectedVersion').trim();
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
}

function keyOfForm(form: FormData): string {
  return text(form, 'idempotency-key').trim() || text(form, 'idempotencyKey').trim();
}

export function parsePublishForm(
  form: FormData,
):
  | { ok: true; id: string; key: string; body: PublishPayslipsBody }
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
  const key = keyOfForm(form);
  if (key === '') errors.key = 'This form is incomplete. Reload the page and try again.';
  const parsed = PublishPayslipsBodySchema.safeParse({
    expectedVersion: expectedVersion ?? 0,
    notify: form.get('notify') === 'on',
  });
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = issue.path.map(String).join('.') || 'form';
      if (!errors[field]) errors[field] = 'Check this value.';
    }
  }
  if (Object.keys(errors).length > 0 || !parsed.success || expectedVersion === null) {
    return { ok: false, errors };
  }
  return { ok: true, id, key, body: parsed.data };
}

export function parseUnpublishForm(
  form: FormData,
):
  | { ok: true; id: string; key: string; body: UnpublishPayslipsBody }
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
  const key = keyOfForm(form);
  if (key === '') errors.key = 'This form is incomplete. Reload the page and try again.';
  const reason = text(form, 'reason').trim();
  if (reason === '' || reason.length > 500) {
    errors.reason = 'Give a reason of up to 500 characters.';
  }
  if (Object.keys(errors).length > 0 || expectedVersion === null) {
    return { ok: false, errors };
  }
  const parsed = UnpublishPayslipsBodySchema.safeParse({ expectedVersion, reason });
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = issue.path.map(String).join('.') || 'form';
      if (!errors[field]) errors[field] = 'Check this value.';
    }
    return { ok: false, errors };
  }
  return { ok: true, id, key, body: parsed.data };
}
