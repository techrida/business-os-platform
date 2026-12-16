import { HttpException } from '@nestjs/common';

export const GL_BOOKS_ERROR_CODES = {
  books_live: 409,
  books_roles_missing: 409,
  books_no_rule_set: 409,
  books_no_periods: 409,
  rebuild_running: 409,
  books_not_trial: 409,
  books_not_clean: 409,
  books_example_config: 409,
  books_start_date_missing: 409,
  books_not_started: 409,
  signoff_document_missing: 422,
  signoff_table_unknown: 422,
} as const;
export type GlBooksErrorCode = keyof typeof GL_BOOKS_ERROR_CODES;

export class GlBooksError extends HttpException {
  constructor(code: GlBooksErrorCode, message: string, details?: Record<string, string>) {
    super(
      { code, message, ...(details === undefined ? {} : { details }) },
      GL_BOOKS_ERROR_CODES[code],
    );
  }
}
