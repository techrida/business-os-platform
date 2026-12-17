import 'server-only';

import {
  PerformanceCycleDetailDtoSchema,
  PerformanceCycleDtoSchema,
  PerformanceGoalDtoSchema,
  PerformanceReviewDtoSchema,
  PerformanceReviewListItemDtoSchema,
  PerformanceTemplateDtoSchema,
  ReviewProjectOptionDtoSchema,
  type CreatePerformanceCycleBody,
  type CreatePerformanceTemplateBody,
  type InviteProjectManagerBody,
  type ListPerformanceReviewsQuery,
  type PerformanceCycleDetailDto,
  type PerformanceCycleDto,
  type PerformanceGoalDto,
  type PerformanceReviewDto,
  type PerformanceReviewListItemDto,
  type PerformanceTemplateDto,
  type PutCycleParticipantsBody,
  type PutReviewGoalsBody,
  type ReviewProjectOptionDto,
  type SavePerformanceTemplateVersionBody,
  type SaveReviewPartBody,
  type SubmitReviewPartBody,
  type UpdatePerformanceCycleBody,
  type ModerateReviewBody,
  type AcknowledgeReviewBody,
  type FinaliseReviewBody,
  type AddReviewAddendumBody,
} from '@bos/contracts';
import { z } from 'zod';

import { call, callList, jsonInit, listQuery, seg } from './api-call';
import type { Session } from './session';

// The workspace's client of `/v1/performance/templates` and `/v1/performance/cycles` (P7 unit H24). H25 and H26 add
// their review routes to this file and reuse its private helpers.

const TEMPLATES = '/v1/performance/templates';
const CYCLES = '/v1/performance/cycles';
const REVIEWS = '/v1/performance/reviews';

export function listPerformanceTemplates(session: Session): Promise<PerformanceTemplateDto[]> {
  return call(session, TEMPLATES, z.array(PerformanceTemplateDtoSchema));
}

/** The API has no single-template route: the list, then the one with this id. */
export async function getPerformanceTemplate(
  session: Session,
  id: string,
): Promise<PerformanceTemplateDto | null> {
  const templates = await listPerformanceTemplates(session);
  return templates.find((t) => t.id === id) ?? null;
}

export function createPerformanceTemplate(
  session: Session,
  body: CreatePerformanceTemplateBody,
): Promise<PerformanceTemplateDto> {
  return call(session, TEMPLATES, PerformanceTemplateDtoSchema, jsonInit('POST', body));
}

export function savePerformanceTemplateVersion(
  session: Session,
  id: string,
  body: SavePerformanceTemplateVersionBody,
): Promise<PerformanceTemplateDto> {
  return call(
    session,
    `${TEMPLATES}/${seg(id)}/versions`,
    PerformanceTemplateDtoSchema,
    jsonInit('POST', body),
  );
}

export function publishPerformanceTemplateVersion(
  session: Session,
  id: string,
  versionId: string,
  expectedVersion: number,
): Promise<PerformanceTemplateDto> {
  return call(
    session,
    `${TEMPLATES}/${seg(id)}/versions/${seg(versionId)}/publish`,
    PerformanceTemplateDtoSchema,
    jsonInit('POST', { expectedVersion }),
  );
}

export function listPerformanceCycles(session: Session): Promise<PerformanceCycleDto[]> {
  return call(session, CYCLES, z.array(PerformanceCycleDtoSchema));
}

export function getPerformanceCycle(
  session: Session,
  id: string,
): Promise<PerformanceCycleDetailDto> {
  return call(session, `${CYCLES}/${seg(id)}`, PerformanceCycleDetailDtoSchema);
}

export function createPerformanceCycle(
  session: Session,
  body: CreatePerformanceCycleBody,
): Promise<PerformanceCycleDto> {
  return call(session, CYCLES, PerformanceCycleDtoSchema, jsonInit('POST', body));
}

export function updatePerformanceCycle(
  session: Session,
  id: string,
  body: UpdatePerformanceCycleBody,
): Promise<PerformanceCycleDto> {
  return call(session, `${CYCLES}/${seg(id)}`, PerformanceCycleDtoSchema, jsonInit('PATCH', body));
}

export function putCycleParticipants(
  session: Session,
  id: string,
  body: PutCycleParticipantsBody,
): Promise<PerformanceCycleDetailDto> {
  return call(
    session,
    `${CYCLES}/${seg(id)}/participants`,
    PerformanceCycleDetailDtoSchema,
    jsonInit('PUT', body),
  );
}

export function movePerformanceCycle(
  session: Session,
  id: string,
  move: 'open' | 'advance' | 'close' | 'discard',
  expectedVersion: number,
): Promise<PerformanceCycleDto> {
  return call(
    session,
    `${CYCLES}/${seg(id)}/${move}`,
    PerformanceCycleDtoSchema,
    jsonInit('POST', { expectedVersion }),
  );
}

// ------------------------------------------------------------------------- reviews (P7 unit H25)

export type WritablePartKind = 'self' | 'manager' | 'pm_feedback';

export function listPerformanceReviews(
  session: Session,
  query: Partial<ListPerformanceReviewsQuery>,
): Promise<{ items: PerformanceReviewListItemDto[]; total: number }> {
  const path = listQuery(REVIEWS, {
    view: query.view,
    cycleId: query.cycleId,
    employeeId: query.employeeId,
    status: query.status,
    limit: query.limit,
    offset: query.offset,
  });
  return callList(session, path, PerformanceReviewListItemDtoSchema);
}

export function getPerformanceReview(session: Session, id: string): Promise<PerformanceReviewDto> {
  return call(session, `${REVIEWS}/${seg(id)}`, PerformanceReviewDtoSchema);
}

export function moderateReview(
  session: Session,
  id: string,
  body: ModerateReviewBody,
): Promise<PerformanceReviewDto> {
  return call(
    session,
    `${REVIEWS}/${seg(id)}/moderate`,
    PerformanceReviewDtoSchema,
    jsonInit('POST', body),
  );
}
export function releaseReview(
  session: Session,
  id: string,
  body: { expectedVersion: number },
): Promise<PerformanceReviewDto> {
  return call(
    session,
    `${REVIEWS}/${seg(id)}/release`,
    PerformanceReviewDtoSchema,
    jsonInit('POST', body),
  );
}
export function acknowledgeReview(
  session: Session,
  id: string,
  body: AcknowledgeReviewBody,
): Promise<PerformanceReviewDto> {
  return call(
    session,
    `${REVIEWS}/${seg(id)}/acknowledge`,
    PerformanceReviewDtoSchema,
    jsonInit('POST', body),
  );
}
export function finaliseReview(
  session: Session,
  id: string,
  body: FinaliseReviewBody,
): Promise<PerformanceReviewDto> {
  return call(
    session,
    `${REVIEWS}/${seg(id)}/finalise`,
    PerformanceReviewDtoSchema,
    jsonInit('POST', body),
  );
}
export function addReviewAddendum(
  session: Session,
  id: string,
  body: AddReviewAddendumBody,
): Promise<PerformanceReviewDto> {
  return call(
    session,
    `${REVIEWS}/${seg(id)}/addendum`,
    PerformanceReviewDtoSchema,
    jsonInit('POST', body),
  );
}

export function saveReviewPart(
  session: Session,
  id: string,
  kind: WritablePartKind,
  body: SaveReviewPartBody,
): Promise<PerformanceReviewDto> {
  return call(
    session,
    `${REVIEWS}/${seg(id)}/parts/${kind}`,
    PerformanceReviewDtoSchema,
    jsonInit('PUT', body),
  );
}

export function submitReviewPart(
  session: Session,
  id: string,
  kind: WritablePartKind,
  body: SubmitReviewPartBody,
): Promise<PerformanceReviewDto> {
  return call(
    session,
    `${REVIEWS}/${seg(id)}/parts/${kind}/submit`,
    PerformanceReviewDtoSchema,
    jsonInit('POST', body),
  );
}

export function putReviewGoals(
  session: Session,
  id: string,
  body: PutReviewGoalsBody,
): Promise<PerformanceGoalDto[]> {
  return call(
    session,
    `${REVIEWS}/${seg(id)}/goals`,
    z.array(PerformanceGoalDtoSchema),
    jsonInit('PUT', body),
  );
}

export function inviteProjectManager(
  session: Session,
  id: string,
  body: InviteProjectManagerBody,
): Promise<PerformanceReviewDto> {
  return call(
    session,
    `${REVIEWS}/${seg(id)}/invite-pm`,
    PerformanceReviewDtoSchema,
    jsonInit('POST', body),
  );
}

export function listReviewProjectOptions(
  session: Session,
  id: string,
): Promise<ReviewProjectOptionDto[]> {
  return call(session, `${REVIEWS}/${seg(id)}/projects`, z.array(ReviewProjectOptionDtoSchema));
}
