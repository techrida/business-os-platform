import { HttpException, HttpStatus } from '@nestjs/common';

export const ASSET_DEPRECIATION_ERROR_CODES = {
  ASSET_NOT_ACTIVE: HttpStatus.CONFLICT,
  ASSET_DISPOSAL_PENDING: HttpStatus.CONFLICT,
  DEPRECIATION_RUN_EXISTS: HttpStatus.CONFLICT,
  DEPRECIATION_EARLIER_PERIOD_OPEN: HttpStatus.CONFLICT,
  DEPRECIATION_EXAMPLE_CONFIG: HttpStatus.CONFLICT,
  DEPRECIATION_LATER_RUN_EXISTS: HttpStatus.CONFLICT,
  PERIOD_CLOSED: HttpStatus.CONFLICT,
} as const;

export type AssetDepreciationErrorCode = keyof typeof ASSET_DEPRECIATION_ERROR_CODES;

export class AssetDepreciationError extends HttpException {
  constructor(
    readonly code: AssetDepreciationErrorCode,
    message: string,
    readonly details?: Record<string, string | number>,
  ) {
    super(
      { code, message, ...(details === undefined ? {} : { details }) },
      ASSET_DEPRECIATION_ERROR_CODES[code],
    );
  }
}
