import 'server-only';

import {
  ManualJournalDetailDtoSchema,
  ManualJournalDtoSchema,
  ManualJournalKindSchema,
  ManualJournalStatusSchema,
  type CreateManualJournalBody,
  type ManualJournalDetailDto,
  type ManualJournalDto,
  type ManualJournalListQuery,
  type ReverseManualJournalBody,
  type UpdateManualJournalBody,
} from '@bos/contracts';

import { call, callList, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

const ROOT = '/v1/gl/manual-journals';

export function listManualJournals(
  session: Session,
  query: Partial<ManualJournalListQuery> = {},
): Promise<{ items: ManualJournalDto[]; total: number }> {
  return callList(
    session,
    listQuery(ROOT, {
      status:
        query.status !== undefined ? ManualJournalStatusSchema.parse(query.status) : undefined,
      kind: query.kind !== undefined ? ManualJournalKindSchema.parse(query.kind) : undefined,
      from: query.from,
      to: query.to,
      limit: query.limit,
      offset: query.offset,
    }),
    ManualJournalDtoSchema,
  );
}

export function getManualJournal(session: Session, id: string): Promise<ManualJournalDetailDto> {
  return call(session, `${ROOT}/${seg(id)}`, ManualJournalDetailDtoSchema);
}

export function createManualJournal(
  session: Session,
  body: CreateManualJournalBody,
  idempotencyKey: string,
): Promise<ManualJournalDetailDto> {
  return call(session, ROOT, ManualJournalDetailDtoSchema, jsonInit('POST', body, idempotencyKey));
}

export function updateManualJournal(
  session: Session,
  id: string,
  body: UpdateManualJournalBody,
  idempotencyKey: string,
): Promise<ManualJournalDetailDto> {
  return call(
    session,
    `${ROOT}/${seg(id)}`,
    ManualJournalDetailDtoSchema,
    jsonInit('PATCH', body, idempotencyKey),
  );
}

export function submitManualJournal(
  session: Session,
  id: string,
  expectedVersion: number,
  idempotencyKey: string,
): Promise<ManualJournalDetailDto> {
  return call(
    session,
    `${ROOT}/${seg(id)}/submit`,
    ManualJournalDetailDtoSchema,
    jsonInit('POST', { expectedVersion }, idempotencyKey),
  );
}

export function discardManualJournal(
  session: Session,
  id: string,
  expectedVersion: number,
  idempotencyKey: string,
): Promise<ManualJournalDetailDto> {
  return call(
    session,
    `${ROOT}/${seg(id)}/discard`,
    ManualJournalDetailDtoSchema,
    jsonInit('POST', { expectedVersion }, idempotencyKey),
  );
}

export function reverseManualJournal(
  session: Session,
  id: string,
  body: ReverseManualJournalBody,
  idempotencyKey: string,
): Promise<ManualJournalDetailDto> {
  return call(
    session,
    `${ROOT}/${seg(id)}/reverse`,
    ManualJournalDetailDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}
