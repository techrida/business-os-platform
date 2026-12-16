import { HttpException, HttpStatus } from '@nestjs/common';

export const FX_ERROR_CODES = {
  FX_CORRECTION_PENDING: HttpStatus.CONFLICT,
  FX_RATE_SUPERSEDED: HttpStatus.CONFLICT,
  FX_REVALUATION_EXISTS: HttpStatus.CONFLICT,
  FX_RATE_MISSING: HttpStatus.UNPROCESSABLE_ENTITY,
  PERIOD_CLOSED: HttpStatus.CONFLICT,
} as const;

export type FxErrorCode = keyof typeof FX_ERROR_CODES;

export class FxError extends HttpException {
  constructor(
    readonly code: FxErrorCode,
    message: string,
    readonly details?: Record<string, string | number>,
  ) {
    super({ code, message, ...(details === undefined ? {} : { details }) }, FX_ERROR_CODES[code]);
  }
}
