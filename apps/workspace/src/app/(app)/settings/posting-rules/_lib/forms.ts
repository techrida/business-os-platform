import {
  CreateRuleSetBodySchema,
  PostingRuleInputSchema,
  SubmitRuleSetBodySchema,
  type CreateRuleSetBody,
  type PostingRuleInput,
  type SubmitRuleSetBody,
} from '@bos/contracts';
import { z } from 'zod';

type ParseResult<T> = { ok: true; data: T } | { ok: false; errors: Record<string, string> };

export function parseCreateRuleSet(form: FormData): ParseResult<CreateRuleSetBody> {
  const parsed = CreateRuleSetBodySchema.safeParse({ from: form.get('from') });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, errors: { form: 'Reload the page and try again.' } };
}

export function parseSaveRules(
  form: FormData,
):
  | { ok: true; id: string; expectedVersion: number; eventType: string; rules: PostingRuleInput[] }
  | { ok: false; errors: Record<string, string> } {
  const rulesField = form.get('rules');
  if (typeof rulesField !== 'string') {
    return { ok: false, errors: { rules: 'The rules could not be read. Reload the page.' } };
  }

  let rawRules: unknown;
  try {
    rawRules = JSON.parse(rulesField);
  } catch {
    return { ok: false, errors: { rules: 'The rules could not be read. Reload the page.' } };
  }

  const parsedRules = z.array(PostingRuleInputSchema).safeParse(rawRules);
  if (!parsedRules.success) {
    const errors: Record<string, string> = {};
    for (const issue of parsedRules.error.issues) {
      const index = issue.path[0];
      if (typeof index === 'number')
        errors[`row.${index}`] ??= 'Complete every field of this line.';
    }
    return {
      ok: false,
      errors: Object.keys(errors).length > 0 ? errors : { form: 'Reload the page and try again.' },
    };
  }

  const id = z.guid().safeParse(form.get('id'));
  const expectedVersion = z
    .number()
    .int()
    .min(1)
    .safeParse(Number(form.get('expectedVersion')));
  const eventType = z.string().min(1).max(80).safeParse(form.get('eventType'));
  if (!id.success || !expectedVersion.success || !eventType.success) {
    return { ok: false, errors: { form: 'Reload the page and try again.' } };
  }
  if (parsedRules.data.some((rule) => rule.eventType !== eventType.data)) {
    return { ok: false, errors: { form: 'Reload the page and try again.' } };
  }
  return {
    ok: true,
    id: id.data,
    expectedVersion: expectedVersion.data,
    eventType: eventType.data,
    rules: parsedRules.data,
  };
}

export function parseSubmitRuleSet(
  form: FormData,
):
  | { ok: true; id: string; data: SubmitRuleSetBody }
  | { ok: false; errors: Record<string, string> } {
  const id = z.guid().safeParse(form.get('id'));
  if (!id.success) return { ok: false, errors: { form: 'Reload the page and try again.' } };

  const parsed = SubmitRuleSetBodySchema.safeParse({
    expectedVersion: Number(form.get('expectedVersion')),
    effectiveFrom: form.get('effectiveFrom'),
  });
  if (!parsed.success) {
    const effectiveDateError = parsed.error.issues.some(
      (issue) => issue.path[0] === 'effectiveFrom',
    );
    return {
      ok: false,
      errors: effectiveDateError
        ? { effectiveFrom: 'Choose the date the rules start.' }
        : { form: 'Reload the page and try again.' },
    };
  }
  return { ok: true, id: id.data, data: parsed.data };
}
