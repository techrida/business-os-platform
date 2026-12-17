import {
  BadRequestException,
  ConflictException,
  UnprocessableEntityException,
} from '@nestjs/common';

export const VERSION_CONFLICT_MESSAGE =
  'This record was changed by someone else; reload it and try again';

export function invalidTransition(message: string): ConflictException {
  return new ConflictException({ code: 'invalid_transition', message });
}

export function unprocessable(message: string): UnprocessableEntityException {
  return new UnprocessableEntityException({ code: 'unprocessable', message });
}

export function badRequest(message: string): BadRequestException {
  return new BadRequestException({ code: 'bad_request', message });
}

export function versionConflict(message = VERSION_CONFLICT_MESSAGE): ConflictException {
  return new ConflictException({ code: 'conflict', message });
}
