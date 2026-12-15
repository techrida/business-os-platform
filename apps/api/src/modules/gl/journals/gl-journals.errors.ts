import { ConflictException, HttpException, HttpStatus } from '@nestjs/common';

export const GL_JOURNAL_ERROR_CODES = {
  journal_period_closed: HttpStatus.CONFLICT,
  journal_not_latest: HttpStatus.CONFLICT,
  books_not_live: HttpStatus.CONFLICT,
} as const;
export type GlJournalErrorCode = keyof typeof GL_JOURNAL_ERROR_CODES;

export class GlJournalError extends HttpException {
  constructor(code: GlJournalErrorCode, message: string, details?: Record<string, string>) {
    super(
      { code, message, ...(details === undefined ? {} : { details }) },
      GL_JOURNAL_ERROR_CODES[code],
    );
  }
}

export const journalConflict = (message: string) =>
  new ConflictException({ code: 'conflict', message });
export const invalidJournalTransition = (message: string, details?: Record<string, string>) =>
  new ConflictException({
    code: 'invalid_transition',
    message,
    ...(details === undefined ? {} : { details }),
  });
