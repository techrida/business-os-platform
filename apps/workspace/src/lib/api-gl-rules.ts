import 'server-only';

import {
  PostingEventPickDtoSchema,
  PostingPreviewDtoSchema,
  PostingRuleSetDetailDtoSchema,
  PostingRuleSetDtoSchema,
  type CreateRuleSetBody,
  type PostingEventPickDto,
  type PostingEventPickQuery,
  type PostingPreviewBody,
  type PostingPreviewDto,
  type PostingRuleSetDetailDto,
  type PostingRuleSetDto,
  type SaveRulesBody,
  type SubmitRuleSetBody,
} from '@bos/contracts';
import { z } from 'zod';

import { call, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

const ROOT = '/v1/gl';

export function listRuleSets(session: Session): Promise<PostingRuleSetDto[]> {
  return call(session, `${ROOT}/rule-sets`, z.array(PostingRuleSetDtoSchema));
}

export function getRuleSet(session: Session, id: string): Promise<PostingRuleSetDetailDto> {
  return call(session, `${ROOT}/rule-sets/${seg(id)}`, PostingRuleSetDetailDtoSchema);
}

export function createRuleSet(
  session: Session,
  body: CreateRuleSetBody,
  idempotencyKey: string,
): Promise<PostingRuleSetDetailDto> {
  return call(
    session,
    `${ROOT}/rule-sets`,
    PostingRuleSetDetailDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function saveRules(
  session: Session,
  id: string,
  body: SaveRulesBody,
  idempotencyKey: string,
): Promise<PostingRuleSetDetailDto> {
  return call(
    session,
    `${ROOT}/rule-sets/${seg(id)}/rules`,
    PostingRuleSetDetailDtoSchema,
    jsonInit('PUT', body, idempotencyKey),
  );
}

export function submitRuleSet(
  session: Session,
  id: string,
  body: SubmitRuleSetBody,
  idempotencyKey: string,
): Promise<PostingRuleSetDto> {
  return call(
    session,
    `${ROOT}/rule-sets/${seg(id)}/submit`,
    PostingRuleSetDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function previewPosting(
  session: Session,
  body: PostingPreviewBody,
  idempotencyKey: string,
): Promise<PostingPreviewDto> {
  return call(
    session,
    `${ROOT}/posting-preview`,
    PostingPreviewDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export function listPostingEvents(
  session: Session,
  query: PostingEventPickQuery,
): Promise<PostingEventPickDto[]> {
  return call(
    session,
    listQuery(`${ROOT}/posting-events`, { eventType: query.eventType, q: query.q }),
    z.array(PostingEventPickDtoSchema),
  );
}
