import 'server-only';

import type {
  CreateDocumentTemplateBody,
  DocumentTemplateDto,
  DocumentTemplateStatus,
  DocumentTemplateType,
  MergeFieldList,
  PreviewDocumentTemplateBody,
  UpdateDocumentTemplateBody,
} from '@bos/contracts';

import type { Session } from './session';

export type TemplateAction = 'publish' | 'set-default' | 'retire';

export function listDocumentTemplates(
  _session: Session,
  _query: { documentType?: DocumentTemplateType; status?: DocumentTemplateStatus } = {},
): Promise<DocumentTemplateDto[]> {
  throw new Error('not implemented');
}

export function getDocumentTemplate(_session: Session, _id: string): Promise<DocumentTemplateDto> {
  throw new Error('not implemented');
}

export function listMergeFields(
  _session: Session,
  _documentType: DocumentTemplateType,
): Promise<MergeFieldList> {
  throw new Error('not implemented');
}

export function createDocumentTemplate(
  _session: Session,
  _body: CreateDocumentTemplateBody,
): Promise<DocumentTemplateDto> {
  throw new Error('not implemented');
}

export function updateDocumentTemplate(
  _session: Session,
  _id: string,
  _body: UpdateDocumentTemplateBody,
): Promise<DocumentTemplateDto> {
  throw new Error('not implemented');
}

export function documentTemplateAction(
  _session: Session,
  _id: string,
  _action: TemplateAction,
  _expectedVersion: number,
): Promise<DocumentTemplateDto> {
  throw new Error('not implemented');
}

export function discardDocumentTemplate(
  _session: Session,
  _id: string,
  _expectedVersion: number,
): Promise<void> {
  throw new Error('not implemented');
}

export const PREVIEW_PATH = '/v1/document-templates/preview';
export type { PreviewDocumentTemplateBody };
