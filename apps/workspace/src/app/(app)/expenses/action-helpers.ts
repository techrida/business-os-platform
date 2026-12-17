import { ErrorBodySchema } from '@bos/contracts';

const FALLBACK = 'Something went wrong. Try again.';

function errorBodyOf(error: unknown) {
  if (typeof error === 'object' && error !== null && 'body' in error) {
    return ErrorBodySchema.safeParse(error.body).data?.error;
  }
  return undefined;
}

export const expenseErrorCode = (error: unknown): string | undefined => errorBodyOf(error)?.code;
export const expenseErrorMessage = (error: unknown): string =>
  errorBodyOf(error)?.message ?? FALLBACK;
