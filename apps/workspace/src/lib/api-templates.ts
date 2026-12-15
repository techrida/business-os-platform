import 'server-only';

import {
  DocumentTemplateDtoSchema,
  MergeFieldListSchema,
  type CreateDocumentTemplateBody,
  type DocumentTemplateDto,
  type DocumentTemplateStatus,
  type DocumentTemplateType,
  type MergeFieldList,
  type PreviewDocumentTemplateBody,
  type UpdateDocumentTemplateBody,
} from '@bos/contracts';
import { z } from 'zod';

import { call, seg } from './api-call';
import type { Session } from './session';

// Settings > Templates (C11's API). Reads are open to staff; every write and the preview need templates.manage,
// which the API checks. Every call carries the staff session.

export type TemplateAction = 'publish' | 'set-default' | 'retire' | 'confirm-wording';

const PATH = '/v1/document-templates';
const List = z.array(DocumentTemplateDtoSchema);

const json = (method: 'POST' | 'PATCH', body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/** In the API's order: type, the default first, then name. */
export function listDocumentTemplates(
  session: Session,
  query: { documentType?: DocumentTemplateType; status?: DocumentTemplateStatus } = {},
): Promise<DocumentTemplateDto[]> {
  const params = new URLSearchParams();
  if (query.documentType !== undefined) params.set('documentType', query.documentType);
  if (query.status !== undefined) params.set('status', query.status);
  const text = params.toString();
  return call(session, text === '' ? PATH : `${PATH}?${text}`, List);
}

export function getDocumentTemplate(session: Session, id: string): Promise<DocumentTemplateDto> {
  return call(session, `${PATH}/${seg(id)}`, DocumentTemplateDtoSchema);
}

export function listMergeFields(
  session: Session,
  documentType: DocumentTemplateType,
): Promise<MergeFieldList> {
  return call(
    session,
    `/v1/document-template-fields?documentType=${encodeURIComponent(documentType)}`,
    MergeFieldListSchema,
  );
}

export function createDocumentTemplate(
  session: Session,
  body: CreateDocumentTemplateBody,
): Promise<DocumentTemplateDto> {
  return call(session, PATH, DocumentTemplateDtoSchema, json('POST', body));
}

export function updateDocumentTemplate(
  session: Session,
  id: string,
  body: UpdateDocumentTemplateBody,
): Promise<DocumentTemplateDto> {
  return call(session, `${PATH}/${seg(id)}`, DocumentTemplateDtoSchema, json('PATCH', body));
}

export function documentTemplateAction(
  session: Session,
  id: string,
  action: TemplateAction,
  expectedVersion: number,
): Promise<DocumentTemplateDto> {
  return call(
    session,
    `${PATH}/${seg(id)}/${seg(action)}`,
    DocumentTemplateDtoSchema,
    json('POST', { expectedVersion }),
  );
}

/** 204: nothing comes back. */
export async function discardDocumentTemplate(
  session: Session,
  id: string,
  expectedVersion: number,
): Promise<void> {
  await call(session, `${PATH}/${seg(id)}/discard`, z.unknown(), json('POST', { expectedVersion }));
}

export const PREVIEW_PATH = `${PATH}/preview`;
export type { PreviewDocumentTemplateBody };
