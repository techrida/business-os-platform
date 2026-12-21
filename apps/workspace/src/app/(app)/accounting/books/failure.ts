import { ErrorBodySchema } from '@bos/contracts';

import { ApiError } from '@/lib/api';

export function booksFailure(err: unknown): { message: string; reload: boolean } {
  const parsed = err instanceof ApiError ? ErrorBodySchema.safeParse(err.body) : null;
  const body = parsed?.success ? parsed.data.error : undefined;
  const code = body?.code;
  if (code === 'books_not_trial') return { message: 'The books are not in trial.', reload: true };
  if (code === 'books_not_clean')
    return { message: body?.message ?? 'The last rebuild did not finish clean.', reload: true };
  if (code === 'books_start_date_missing')
    return { message: 'Set the books start date first.', reload: false };
  if (code === 'rebuild_running') return { message: 'A rebuild is already running.', reload: true };
  if (code === 'books_roles_missing')
    return { message: 'Set an account for every required role first.', reload: true };
  if (code === 'signoff_document_missing')
    return { message: 'Attach the signed letter.', reload: false };
  if (code === 'conflict')
    return { message: 'Someone changed the books. Reload the page.', reload: true };
  if (code === 'books_example_config') {
    const details = body?.details ?? {};
    const parts = [
      details.missingSignoffs ? `Missing sign-offs: ${details.missingSignoffs}` : null,
      details.exampleAccounts
        ? `Example accounts with a balance: ${details.exampleAccounts}`
        : null,
      details.exampleRuleSet ? 'An example posting rule set is still active' : null,
    ].filter(Boolean);
    return {
      message: `Some settings are still examples${parts.length ? `: ${parts.join('; ')}` : '.'}`,
      reload: true,
    };
  }
  return {
    message: 'The books could not be updated. Try again or reload the page.',
    reload: err instanceof ApiError && err.status === 409,
  };
}
