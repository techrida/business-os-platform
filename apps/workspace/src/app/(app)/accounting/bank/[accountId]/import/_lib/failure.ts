import { ErrorBodySchema } from '@bos/contracts';

import { ApiError } from '@/lib/api';

import { failureWith, type ProcFailure } from '../../../../../procurement/orders/_lib/failure-core';

const WORDS: Record<string, string> = {
  STATEMENT_PROFILE_MISSING: 'Set up the columns of this bank account first.',
  STATEMENT_EXPIRED: 'This preview has expired. Upload the statement again.',
  STATEMENT_HAS_ERRORS: 'Some lines have errors. Fix the file and upload it again.',
  STATEMENT_BALANCE_MISMATCH: 'The balances do not add up. Check the opening and closing balance.',
};

const MOVED = { message: 'This statement changed. Reload the page.', reload: true };

export function statementFailure(err: unknown): ProcFailure {
  if (err instanceof ApiError) {
    const parsed = ErrorBodySchema.safeParse(err.body);
    const error = parsed.success ? parsed.data.error : undefined;
    if (err.status === 422 && error?.code === 'STATEMENT_FILE_INVALID' && error.message !== '') {
      return { message: error.message, reload: false, definite: true, status: 422 };
    }
    if (err.status === 413) {
      return {
        message: 'The file is larger than 5 MB.',
        reload: false,
        definite: true,
        status: 413,
      };
    }
    if (err.status === 415) {
      return { message: 'Upload a CSV file.', reload: false, definite: true, status: 415 };
    }
  }
  return failureWith(err, {
    notFound: 'We could not find that statement.',
    noPermission: 'Your roles do not include importing statements.',
    conflictFallback: MOVED.message,
    conflict: (code) => {
      if (code === 'invalid_transition' || code === 'conflict') return MOVED;
      const message = code === undefined ? undefined : WORDS[code];
      return message === undefined ? undefined : { message, reload: false };
    },
    unprocessable: (code) => (code === undefined ? undefined : WORDS[code]),
  });
}
