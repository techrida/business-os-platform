import 'server-only';

import {
  AdviserSignoffDtoSchema,
  GlBooksDtoSchema,
  GlExceptionListQuerySchema,
  IgnoreExceptionBodySchema,
  OpenBooksBodySchema,
  PostingExceptionDtoSchema,
  PostingRunDetailDtoSchema,
  PostingRunDtoSchema,
  RecordSignoffBodySchema,
  TieOutDtoSchema,
  TieOutQuerySchema,
  UpdateGlBooksBodySchema,
  VersionBodySchema,
  type AdviserSignoffDto,
  type GlBooksDto,
  type GlExceptionListQuery,
  type IgnoreExceptionBody,
  type OpenBooksBody,
  type PostingExceptionDto,
  type PostingRunDetailDto,
  type PostingRunDto,
  type RecordSignoffBody,
  type TieOutDto,
  type UpdateGlBooksBody,
  type VersionBody,
  type PostingExceptionStatus,
} from '@bos/contracts';
import { z } from 'zod';

import { call, callList, jsonInit, listQuery, seg } from './api-procurement';
import type { Session } from './session';

const ROOT = '/v1/gl';
const SignoffsSchema = z.array(AdviserSignoffDtoSchema);
const TieOutsSchema = z.array(TieOutDtoSchema);

export function getGlBooks(session: Session): Promise<GlBooksDto> {
  return call(session, `${ROOT}/books`, GlBooksDtoSchema);
}

export function updateGlBooks(
  session: Session,
  body: UpdateGlBooksBody,
  key: string,
): Promise<GlBooksDto> {
  return call(
    session,
    `${ROOT}/books`,
    GlBooksDtoSchema,
    jsonInit('PATCH', UpdateGlBooksBodySchema.parse(body), key),
  );
}

export function startTrial(session: Session, body: VersionBody, key: string): Promise<GlBooksDto> {
  return call(
    session,
    `${ROOT}/books/start-trial`,
    GlBooksDtoSchema,
    jsonInit('POST', VersionBodySchema.parse(body), key),
  );
}

export function startRebuild(
  session: Session,
  body: VersionBody,
  key: string,
): Promise<PostingRunDto> {
  return call(
    session,
    `${ROOT}/books/rebuild`,
    PostingRunDtoSchema,
    jsonInit('POST', VersionBodySchema.parse(body), key),
  );
}

export function openBooks(
  session: Session,
  body: OpenBooksBody,
  key: string,
  idToken: string | undefined,
): Promise<PostingRunDto> {
  const init = jsonInit('POST', OpenBooksBodySchema.parse(body), key);
  if (idToken) init.headers = { ...init.headers, 'x-bos-id-token': idToken };
  return call(session, `${ROOT}/books/open`, PostingRunDtoSchema, init);
}

export function listPostingRuns(
  session: Session,
  query: { limit?: number; offset?: number },
): Promise<{ items: PostingRunDto[]; total: number }> {
  return callList(session, listQuery(`${ROOT}/posting-runs`, query), PostingRunDtoSchema);
}

export function getPostingRun(session: Session, id: string): Promise<PostingRunDetailDto> {
  return call(session, `${ROOT}/posting-runs/${seg(id)}`, PostingRunDetailDtoSchema);
}

export function exportPostingRun(session: Session, id: string): Promise<PostingRunDetailDto> {
  return call(session, `${ROOT}/posting-runs/${seg(id)}/export`, PostingRunDetailDtoSchema, {
    method: 'POST',
  });
}

export function listPostingExceptions(
  session: Session,
  query: {
    status?: PostingExceptionStatus;
    code?: GlExceptionListQuery['code'];
    limit?: number;
    offset?: number;
  },
): Promise<{ items: PostingExceptionDto[]; total: number }> {
  return callList(
    session,
    listQuery(`${ROOT}/exceptions`, GlExceptionListQuerySchema.parse(query)),
    PostingExceptionDtoSchema,
  );
}

export function retryPostingException(
  session: Session,
  id: string,
  body: VersionBody,
  key: string,
): Promise<PostingExceptionDto> {
  return call(
    session,
    `${ROOT}/exceptions/${seg(id)}/retry`,
    PostingExceptionDtoSchema,
    jsonInit('POST', VersionBodySchema.parse(body), key),
  );
}

export function ignorePostingException(
  session: Session,
  id: string,
  body: IgnoreExceptionBody,
  key: string,
): Promise<PostingExceptionDto> {
  return call(
    session,
    `${ROOT}/exceptions/${seg(id)}/ignore`,
    PostingExceptionDtoSchema,
    jsonInit('POST', IgnoreExceptionBodySchema.parse(body), key),
  );
}

export function listSignoffs(session: Session): Promise<AdviserSignoffDto[]> {
  return call(session, `${ROOT}/signoffs`, SignoffsSchema);
}

export function recordSignoff(
  session: Session,
  body: RecordSignoffBody,
  key: string,
): Promise<AdviserSignoffDto> {
  return call(
    session,
    `${ROOT}/signoffs`,
    AdviserSignoffDtoSchema,
    jsonInit('POST', RecordSignoffBodySchema.parse(body), key),
  );
}

export function getTieOuts(session: Session, asOf?: string): Promise<TieOutDto[]> {
  const query = TieOutQuerySchema.parse(asOf ? { asOf } : {});
  return call(session, listQuery(`${ROOT}/tie-outs`, query), TieOutsSchema);
}
