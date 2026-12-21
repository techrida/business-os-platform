// The refusals of the contract routes (C14). Codes and statuses are the commercial error registry's
// (COMMERCIAL_ERROR_CODES, packages/contracts/src/commercial-errors.ts); the services throw these makers only.
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { pgErrorCode } from '../../platform/db/busy';

export const contractNotFound = (message = 'Contract not found') =>
  new NotFoundException({ code: 'not_found', message });

export const quotationNotAccepted = () =>
  new ConflictException({
    code: 'quotation_not_accepted',
    message: 'Only an accepted quotation version can become a contract',
  });

export const contractExistsForQuotation = () =>
  new ConflictException({
    code: 'contract_exists_for_quotation',
    message: 'This quotation already has a contract.',
  });

export const templateNotPublished = (message = 'The template is not published.') =>
  new BadRequestException({ code: 'template_not_published', message });

export const templateTypeMismatch = () =>
  new BadRequestException({
    code: 'template_type_mismatch',
    message: 'This template is for another kind of document.',
  });

export const versionNotEditable = () =>
  new ConflictException({
    code: 'contract_version_not_editable',
    message: 'This contract version can no longer be changed.',
  });

export const unknownMergeField = (keys: readonly string[]) =>
  new BadRequestException({
    code: 'unknown_merge_field',
    message: 'The text uses a field that does not exist.',
    details: { fields: keys.join(',') },
  });

export const routeMissing = () =>
  new ConflictException({
    code: 'contract_route_missing',
    message: 'Contract approval is not set up yet.',
  });

export const versionLive = () =>
  new ConflictException({
    code: 'contract_version_live',
    message: 'A version of this contract is already in progress.',
  });

export const notRevisable = () =>
  new ConflictException({
    code: 'contract_not_revisable',
    message: 'This contract cannot be revised now.',
  });

export const notActive = () =>
  new ConflictException({ code: 'contract_not_active', message: 'This contract is not active.' });

export const pdfNotReady = () =>
  new ConflictException({
    code: 'contract_pdf_not_ready',
    message: 'The contract PDF is not ready yet. Try again in a moment.',
  });

export const pdfUnavailable = () =>
  new ServiceUnavailableException({
    code: 'contract_pdf_unavailable',
    message: 'The contract PDF cannot be made right now. Try again later.',
  });

export const pdfRetryNotNeeded = () =>
  new ConflictException({
    code: 'contract_pdf_retry_not_needed',
    message: 'The contract PDF does not need another try.',
  });

/** The 409 updateVersioned answers for a stale expectedVersion, for checks made before it runs. */
export const staleVersion = () =>
  new ConflictException('This record was changed by someone else; reload it and try again');

/** The pg error's constraint name, also through drizzle's wrapper (as timesheets.rules.ts reads it). */
export function pgConstraintOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof current !== 'object' || current === null) return undefined;
    const { constraint, cause } = current as { constraint?: unknown; cause?: unknown };
    if (typeof constraint === 'string') return constraint;
    current = cause;
  }
  return undefined;
}

/** The HTTP answer for a unique index the services race against, or undefined for any other database error. */
export function contractDbError(error: unknown): Error | undefined {
  if (pgErrorCode(error) !== '23505') return undefined;
  const constraint = pgConstraintOf(error);
  if (constraint === 'contracts_one_live_per_quotation_idx') return contractExistsForQuotation();
  if (constraint === 'contract_versions_one_live_idx') return versionLive();
  return undefined;
}
