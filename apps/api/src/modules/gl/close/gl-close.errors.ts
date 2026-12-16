import { HttpException, HttpStatus } from '@nestjs/common';

export const GL_CLOSE_ERROR_CODES = {
  close_item_has_blockers: HttpStatus.CONFLICT,
  close_item_not_waivable: HttpStatus.CONFLICT,
  fiscal_year_periods_open: HttpStatus.CONFLICT,
  retained_earnings_role_missing: HttpStatus.CONFLICT,
} as const;
export type GlCloseErrorCode = keyof typeof GL_CLOSE_ERROR_CODES;

export class GlCloseError extends HttpException {
  constructor(code: GlCloseErrorCode, message: string, details?: Record<string, string>) {
    super(
      { code, message, ...(details === undefined ? {} : { details }) },
      GL_CLOSE_ERROR_CODES[code],
    );
  }
}
