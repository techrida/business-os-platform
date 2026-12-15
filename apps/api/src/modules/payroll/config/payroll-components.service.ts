// Payroll components: errors and service (P7 F28; filled in Step 9).
import { HttpException, HttpStatus } from '@nestjs/common';

export const PAYROLL_ERROR_CODES = {
  payroll_component_code_taken: HttpStatus.CONFLICT,
  payroll_version_overlaps_locked_run: HttpStatus.CONFLICT,
  payroll_formula_invalid: HttpStatus.UNPROCESSABLE_ENTITY,
  payroll_table_invalid: HttpStatus.UNPROCESSABLE_ENTITY,
} as const;
export type PayrollErrorCode = keyof typeof PAYROLL_ERROR_CODES;

export class PayrollError extends HttpException {
  constructor(
    readonly code: PayrollErrorCode,
    message: string,
    readonly details?: Record<string, string>,
  ) {
    super({ code, message, ...(details ? { details } : {}) }, PAYROLL_ERROR_CODES[code]);
  }
}
