// The customer's evidence files on a quotation version in the portal (C28, US-219): declare a file, send its bytes,
// read its scan state, and send a missing document after the acceptance until staff confirm.
import type { Readable } from 'node:stream';

import {
  type CreateDocumentBody,
  type CustomerQuotationView,
  type DocumentVersionDto,
  type PortalEvidenceUploadStatus,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import { DB, type Db } from '../../platform/db/db.module';
import { DocumentsService } from '../../platform/documents/documents.service';
import { NotifyService } from '../../platform/notify/notify.service';
import { PortalCaller, PortalTxActor } from './portal.caller';
import { PortalService } from './portal.service';
import { PORTAL_RESPOND_STORE, type PortalRespondStore } from './portal.store';

@Injectable()
export class PortalEvidenceService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: PortalCaller,
    private readonly txActor: PortalTxActor,
    @Inject(PORTAL_RESPOND_STORE) private readonly store: PortalRespondStore,
    private readonly documents: DocumentsService,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly portal: PortalService,
  ) {}

  /** `POST :id/evidence-files`: declares one file; returns where to PUT its bytes. */
  createUpload(
    _versionId: string,
    _body: Pick<CreateDocumentBody, 'filename' | 'declaredMime' | 'sizeBytes'>,
  ): Promise<{ documentId: string; versionId: string; uploadPath: string }> {
    throw new Error('not implemented');
  }

  /** `PUT :id/evidence-files/:docId/versions/:verId/content`: the raw bytes of a file the caller declared. */
  receiveUpload(
    _versionId: string,
    _documentId: string,
    _documentVersionId: string,
    _src: Readable,
    _contentLength: number,
  ): Promise<DocumentVersionDto> {
    throw new Error('not implemented');
  }

  /** `GET :id/evidence-files/:documentId`: the scan state of a file the caller uploaded to this version. */
  uploadStatus(_versionId: string, _documentId: string): Promise<PortalEvidenceUploadStatus> {
    throw new Error('not implemented');
  }

  /** `POST :id/evidence`: a missing document after the acceptance, until staff confirm. 201 with the view. */
  add(
    _versionId: string,
    _idempotencyKey: string | undefined,
    _body: unknown,
  ): Promise<CustomerQuotationView> {
    throw new Error('not implemented');
  }
}
