import { ErrorBodySchema } from '@bos/contracts';

import { ApiError } from '@/lib/api';

// Words for every refusal a review screen can get (P7 unit H25; section 9f).

function fieldsOf(err: unknown): { code?: string; message?: string } {
  if (!(err instanceof ApiError)) return {};
  const parsed = ErrorBodySchema.safeParse(err.body);
  if (!parsed.success) return {};
  const e = parsed.data.error;
  return { code: e.code, message: e.message };
}

export function reviewFailure(err: unknown): string {
  if (!(err instanceof ApiError)) return 'Could not save. Try again.';
  const { status } = err;
  const { code, message } = fieldsOf(err);
  if (status === 401) return 'Your session ended. Sign in again to continue.';
  if (status === 403) return 'Your roles do not allow this.';
  if (status === 404) return 'We could not find this review. Reload the page.';
  if (status === 409) {
    if (code === 'finalise_reason_required') {
      return 'Give a reason to finalise a review the employee has not acknowledged.';
    }
    if (code === 'review_part_not_writable') {
      return 'You cannot change this part now. Reload the page.';
    }
    if (code === 'review_status_invalid') return 'This review has moved on. Reload the page.';
    if (code === 'review_answers_incomplete') {
      return 'Answer every required question before you submit.';
    }
    if (code === 'not_project_manager_of_employee') {
      return 'That project has no project manager who can give feedback.';
    }
    return 'This page is out of date. Reload it and try again.';
  }
  if (status === 400) {
    return message !== undefined && message !== '' ? message : 'Check the answers and try again.';
  }
  return 'Could not save. Try again.';
}
