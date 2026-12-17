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

export function previewOpeningItems(
  session: Session,
  fileName: string,
  bytes: ArrayBuffer,
): Promise<OpeningItemImportDto> {
  const path = `${ROOT}/items/preview?${new URLSearchParams({ filename: fileName.slice(0, 200) })}`;
  return call(session, path, OpeningItemImportDtoSchema, {
    method: 'POST',
    headers: { 'content-type': 'text/csv' },
    body: bytes,
  });
}

export function getOpeningImport(session: Session, id: string): Promise<OpeningItemImportDto> {
  return call(session, `${ROOT}/items/imports/${seg(id)}`, OpeningItemImportDtoSchema);
}

export function commitOpeningImport(session: Session, id: string): Promise<OpeningItemImportDto> {
  return call(session, `${ROOT}/items/imports/${seg(id)}/commit`, OpeningItemImportDtoSchema, {
    method: 'POST',
  });
}
