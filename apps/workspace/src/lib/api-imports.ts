import 'server-only';

import {
  ErrorBodySchema,
  type PartyImportBatch,
  PartyImportBatchSchema,
  type PartyImportDetail,
  PartyImportDetailSchema,
  type PartyImportKind,
  type ResolvePartyImportRowBody,
  ResolvePartyImportRowBodySchema,
} from '@bos/contracts';
import { z } from 'zod';

import { ApiError } from './api';
import { call, jsonInit, queryPath, seg } from './api-call';
import { failureOf } from './api-kernel';
import type { Session } from './session';

/**
 * Typed calls from the workspace BFF to the unified 19-column party import routes (`/v1/imports`). Server-only:
 * every call carries the user's access token. The upload goes to the API as the raw bytes with the format's content
 * type (CSV text, .xlsx or .ods; the API parses and checks it; nothing is stored but the batch record), and each
 * response is parsed with the contract's schema.
 */

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const ODS_TYPE = 'application/vnd.oasis.opendocument.spreadsheet';

/** The content type an uploaded import file is sent with, chosen by its extension (CSV otherwise). */
export function contentTypeOfImportFile(fileName: string): string {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.xlsx')) return XLSX_TYPE;
  if (lower.endsWith('.ods')) return ODS_TYPE;
  return 'text/csv';
}

/** Uploads the file's bytes for checking. Answers the previewed batch (201). */
export function previewImport(
  session: Session,
  fileName: string,
  bytes: ArrayBuffer,
): Promise<PartyImportDetail> {
  return call(
    session,
    queryPath('/v1/imports', { filename: fileName.slice(0, 200) }),
    PartyImportDetailSchema,
    {
      method: 'POST',
      headers: { 'content-type': contentTypeOfImportFile(fileName) },
      body: bytes,
    },
  );
}

/** Persists the user's Q-7 merge/attach or new choice for one preview row. */
export function resolveImportRow(
  session: Session,
  id: string,
  body: ResolvePartyImportRowBody,
): Promise<PartyImportDetail> {
  return call(
    session,
    `/v1/imports/${seg(id)}/resolution`,
    PartyImportDetailSchema,
    jsonInit('POST', ResolvePartyImportRowBodySchema.parse(body)),
  );
}

/** Creates the valid rows of a previewed batch. Committing a committed batch answers it again unchanged. */
export function commitImport(session: Session, id: string): Promise<PartyImportDetail> {
  return call(session, `/v1/imports/${seg(id)}/commit`, PartyImportDetailSchema, {
    method: 'POST',
  });
}

export function getImport(session: Session, id: string): Promise<PartyImportDetail> {
  return call(session, `/v1/imports/${seg(id)}`, PartyImportDetailSchema);
}

export function listImports(session: Session, kind?: PartyImportKind): Promise<PartyImportBatch[]> {
  return call(session, queryPath('/v1/imports', { kind }), z.array(PartyImportBatchSchema));
}

/**
 * What to tell the person when an import call failed. The import API's own refusals (400 file/template, 404 not
 * found, 409 expired/committed/conflict, 413 over 2 MB, 415 content type) carry a message written for this screen and
 * naming columns, never cell values, so it is shown as it is; every other failure uses the shared wording.
 */
export function importFailureMessage(err: unknown): string {
  if (
    err instanceof ApiError &&
    (err.status === 400 ||
      err.status === 404 ||
      err.status === 409 ||
      err.status === 413 ||
      err.status === 415)
  ) {
    const parsed = ErrorBodySchema.safeParse(err.body);
    if (parsed.success && parsed.data.error.message !== '') return parsed.data.error.message;
  }
  return failureOf(err).message;
}
