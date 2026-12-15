import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';

import { pgErrorCode } from '../../../platform/db/busy';

const conflict = (code: string, message: string) => new ConflictException({ code, message });

export const signingSwitchedOff = () =>
  conflict('signing_switched_off', 'Signing requests are switched off for this company.');
export const versionNotApproved = () =>
  conflict(
    'contract_version_not_approved',
    'Only an approved contract version can be sent for signature.',
  );
export const requestOpen = () =>
  conflict('signature_request_open', 'A signing request is already open for this contract.');
export const requestClosed = () =>
  conflict('signature_request_closed', 'This signing request is closed.');
export const wordingUnconfirmed = () =>
  conflict(
    'template_wording_unconfirmed',
    'The wording of this contract template is not confirmed yet.',
  );
export const signerNotNamed = () =>
  conflict('signer_not_named', 'Name every signer before sending.');
export const signerNotPortalUser = () =>
  new BadRequestException({
    code: 'signer_not_portal_user',
    message: 'The customer signer needs a portal account.',
  });
export const hashMismatch = () =>
  conflict(
    'document_hash_mismatch',
    'The contract changed after you opened it. Reload and read it again.',
  );
export const notYourTurn = () =>
  conflict('not_your_turn', 'It is not your turn to sign this contract.');
export const badSignatureImage = () =>
  new BadRequestException({
    code: 'invalid_signature_image',
    message: 'The signature could not be read. Draw it again.',
  });
export const badSignedCopy = () =>
  new BadRequestException({
    code: 'invalid_signed_copy_document',
    message: 'This file cannot be used as the signed copy.',
  });
export const notClean = () =>
  new UnprocessableEntityException({
    code: 'attachment_not_clean',
    message: 'A file is still being checked or failed the virus scan.',
  });
export const codeRequired = () =>
  conflict('signing_code_required', 'Ask for a signing code first.');
export const codeInvalid = () => conflict('signing_code_invalid', 'The signing code is wrong.');
export const codeExpired = () =>
  conflict('signing_code_expired', 'The signing code has expired. Ask for a new one.');
export const codeLocked = () =>
  new HttpException(
    { code: 'signing_code_locked', message: 'Too many wrong codes. Ask for a new one.' },
    429,
  );
export const codeTooSoon = () =>
  new HttpException(
    { code: 'signing_code_too_soon', message: 'Wait a minute before asking for another code.' },
    429,
  );
export const codeNotSent = () =>
  new ServiceUnavailableException({
    code: 'unavailable',
    message: 'The code could not be sent. Try again in a minute.',
  });
export const badExpiry = () =>
  new BadRequestException({
    code: 'validation_failed',
    message: 'Choose an expiry date from tomorrow up to 90 days ahead.',
    details: { field: 'expiresOn' },
  });
export const requestNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Signing request not found' });
export const stepUpRequired = () =>
  new HttpException({ code: 'step_up_required', message: 'Sign in again to countersign.' }, 401);

function constraintOf(error: unknown): string | undefined {
  let current = error;
  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof current !== 'object' || current === null) return undefined;
    const value = current as { constraint?: unknown; cause?: unknown };
    if (typeof value.constraint === 'string') return value.constraint;
    current = value.cause;
  }
  return undefined;
}

export function contractDbError(error: unknown): Error | undefined {
  return pgErrorCode(error) === '23505' &&
    constraintOf(error) === 'contract_signature_requests_one_open_idx'
    ? requestOpen()
    : undefined;
}
