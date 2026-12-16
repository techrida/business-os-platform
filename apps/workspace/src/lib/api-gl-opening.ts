import 'server-only';

import {
  ManualJournalDetailDtoSchema,
  OpeningItemImportDtoSchema,
  OpeningStatusDtoSchema,
  type CreateOpeningJournalBody,
  type ManualJournalDetailDto,
  type OpeningItemImportDto,
  type OpeningStatusDto,
} from '@bos/contracts';

import { ApiError, apiFetch, readBody } from './api';
import { call, jsonInit, seg } from './api-procurement';
import type { Session } from './session';

const ROOT = '/v1/gl/opening';

export function getOpeningStatus(session: Session): Promise<OpeningStatusDto> {
  return call(session, ROOT, OpeningStatusDtoSchema);
}

export function createOpeningJournal(
  session: Session,
  body: CreateOpeningJournalBody,
  idempotencyKey: string,
): Promise<ManualJournalDetailDto> {
  return call(
    session,
    `${ROOT}/trial-balance`,
    ManualJournalDetailDtoSchema,
    jsonInit('POST', body, idempotencyKey),
  );
}

export async function previewOpeningItems(
  session: Session,
  fileName: string,
  bytes: ArrayBuffer,
): Promise<OpeningItemImportDto> {
  const path = `${ROOT}/items/preview?${new URLSearchParams({ filename: fileName.slice(0, 200) })}`;
  const response = await apiFetch(session, path, {
    method: 'POST',
    headers: { 'content-type': 'text/csv' },
    body: bytes,
  });
  const body = await readBody(response);
  if (!response.ok)
    throw new ApiError(response.status, 'POST /v1/gl/opening/items/preview failed', body);
  const parsed = OpeningItemImportDtoSchema.safeParse(body);
  if (!parsed.success)
    throw new ApiError(
      502,
      'POST /v1/gl/opening/items/preview returned an invalid body',
      parsed.error.issues,
    );
  return parsed.data;
}

export function getOpeningImport(session: Session, id: string): Promise<OpeningItemImportDto> {
  return call(session, `${ROOT}/items/imports/${seg(id)}`, OpeningItemImportDtoSchema);
}

export function commitOpeningImport(session: Session, id: string): Promise<OpeningItemImportDto> {
  return call(session, `${ROOT}/items/imports/${seg(id)}/commit`, OpeningItemImportDtoSchema, {
    method: 'POST',
  });
}
