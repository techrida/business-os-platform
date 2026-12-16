import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';

export const reviewNotFound = (): NotFoundException =>
  new NotFoundException({ code: 'not_found', message: 'Review not found' });
export const partNotWritable = (
  message = 'You cannot write this part of the review now.',
): ConflictException => new ConflictException({ code: 'review_part_not_writable', message });
export const reviewStatusInvalid = (): ConflictException =>
  new ConflictException({
    code: 'review_status_invalid',
    message: 'This review has moved past that step.',
  });
export const answersIncomplete = (): ConflictException =>
  new ConflictException({
    code: 'review_answers_incomplete',
    message: 'Answer every required question before you submit.',
  });
export const notProjectManager = (): ConflictException =>
  new ConflictException({
    code: 'not_project_manager_of_employee',
    message: 'This project has no project manager who can give feedback on this employee.',
  });
export const staleVersion = (): ConflictException =>
  new ConflictException('This record was changed by someone else; reload it and try again');
export const badRequest = (message: string): BadRequestException =>
  new BadRequestException({ code: 'bad_request', message });
