// The error bodies every PM route answers with, in one place. ErrorBodyFilter passes only allow-listed codes: a 403
// always reaches the client as `forbidden` (the PM codes below stay on the thrown exception, where a service test
// reads them with getResponse()), and a 422 keeps its details only under `unprocessable`, so the PM rule code rides
// in `details.rule` next to the field. Change these helpers, not their callers, once the filter lists the PM codes.
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

/** The key of `details` that names the PM rule a 422 broke (`assignee_not_team_member`, `project_read_only`). */
export const PM_RULE_DETAIL = 'rule';

/** US-209: only the project's Project Manager may do this (create a work item, set its assignees). */
export function pmOnly(): ForbiddenException {
  return new ForbiddenException({
    code: 'pm_only',
    message: "Only this project's Project Manager can do this.",
  });
}

/** Progress on a work item by someone who is neither the PM, a writer on the project, nor an assignee. */
export function notAssignee(): ForbiddenException {
  return new ForbiddenException({
    code: 'not_assignee',
    message: 'Only the people assigned to this work item can update it.',
  });
}

/** A write that names an `expectedVersion` the row has moved past. */
export function staleVersion(what = 'record'): ConflictException {
  return new ConflictException({
    code: 'conflict',
    message: `This ${what} was changed by someone else. Reload and try again.`,
  });
}

/** A PM rule refused the request; `field` is the body field the client shows the message next to. */
export function unprocessable(
  field: string,
  code: string,
  message: string,
): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'unprocessable',
    message,
    details: { [field]: message, [PM_RULE_DETAIL]: code },
    fieldErrors: { [field]: message },
  });
}

/** Absent, in another tenant or entity, or out of the caller's reach: all answered alike. */
export function notFound(what: string): NotFoundException {
  return new NotFoundException(`${what} not found`);
}
