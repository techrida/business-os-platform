import { ErrorBodySchema } from '@bos/contracts';

import { ApiError } from '@/lib/api';

import { eventTypeLabel } from './rules-model';

export function rulesFailure(
  err: unknown,
  op: 'load' | 'save' | 'submit' | 'create',
  keptCount?: number,
): { message: string; reload: boolean; errors?: Record<string, string> } {
  if (!(err instanceof ApiError)) {
    return {
      message: 'The platform did not respond. Nothing was saved; try again in a moment.',
      reload: false,
    };
  }
  const parsed = ErrorBodySchema.safeParse(err.body);
  const failure = parsed.success ? parsed.data.error : undefined;
  const code = failure?.code;
  const details = failure?.details ?? {};
  const messages: Record<string, string> = {
    rule_set_draft_exists: 'A draft already exists. Open it from the list of rule sets.',
    rule_set_no_active:
      'There is no active set to copy. Create the first set from the default rules.',
    rule_set_not_draft: 'This set is no longer a draft. Reload the page.',
    conflict: 'Someone changed this set since you opened it. Reload the page.',
    not_found: 'This set no longer exists. Reload the page.',
    NO_ELIGIBLE_APPROVER:
      'Nobody can approve this set. Ask an administrator to give a second Finance person the approval role.',
    posting_original_missing: 'That document is no longer stored.',
  };

  if (code === 'rule_invalid') {
    const errors: Record<string, string> = {};
    for (const [key, value] of Object.entries(details)) {
      const match = /^rules\.(\d+)$/.exec(key);
      if (!match) continue;
      const index = Number(match[1]);
      const field =
        keptCount !== undefined && index >= keptCount ? `row.${index - keptCount}` : 'form';
      errors[field] = String(value);
    }
    if (errors.form !== undefined) {
      errors.form = 'Some rules of other document kinds are not valid. Open them to fix.';
    }
    return {
      message: 'Some lines are not valid. See the marked lines.',
      reload: false,
      ...(Object.keys(errors).length > 0 ? { errors } : {}),
    };
  }
  if (code === 'rule_set_unbalanced') {
    const eventTypes = String(details.eventTypes ?? '')
      .split(',')
      .map((eventType) => eventType.trim())
      .filter(Boolean)
      .map(eventTypeLabel);
    return {
      message: `The rules do not balance for: ${eventTypes.join(', ')}.`,
      reload: false,
    };
  }
  if (code === 'conflict' || code === 'not_found' || code === 'rule_set_not_draft') {
    return { message: messages[code]!, reload: true };
  }
  if (err.status === 403 && failure?.reason === 'no_permission') {
    return { message: 'Your roles do not include changing posting rules.', reload: false };
  }
  if (code !== undefined && messages[code] !== undefined) {
    return { message: messages[code], reload: false };
  }
  return {
    message:
      op === 'load'
        ? 'The posting rules could not be loaded. Try again in a moment.'
        : 'The platform did not respond. Nothing was saved; try again in a moment.',
    reload: false,
  };
}
