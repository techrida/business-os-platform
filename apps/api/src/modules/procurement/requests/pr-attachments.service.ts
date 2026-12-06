// PurchaseRequestAttachmentsService (unit S01): the files of a purchase request. A file is a kernel document of owner
// type `purchase_request`; a row of purchase_request_attachments links it to the request with the two marks the
// requester sets (share with vendors, emergency evidence). Files change only while the request is a draft or
// returned (409 invalid_transition otherwise), a request outside the caller's scope is a 404, and every write runs
// in withIdempotency.
import type {
  LinkPurchaseRequestFileBody,
  PurchaseRequestAttachmentView,
  UpdatePurchaseRequestAttachmentBody,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { PurchaseRequestsCaller } from './purchase-requests.caller';

@Injectable()
export class PurchaseRequestAttachmentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
    private readonly documents: DocumentsService,
    private readonly caller: PurchaseRequestsCaller,
  ) {}

  list(_purchaseRequestId: string): Promise<PurchaseRequestAttachmentView[]> {
    throw new Error('not implemented');
  }

  link(
    _purchaseRequestId: string,
    _body: LinkPurchaseRequestFileBody,
    _idempotencyKey: string,
  ): Promise<PurchaseRequestAttachmentView> {
    throw new Error('not implemented');
  }

  update(
    _purchaseRequestId: string,
    _attachmentId: string,
    _body: UpdatePurchaseRequestAttachmentBody,
    _idempotencyKey: string,
  ): Promise<PurchaseRequestAttachmentView> {
    throw new Error('not implemented');
  }

  remove(_purchaseRequestId: string, _attachmentId: string, _idempotencyKey: string): Promise<void> {
    throw new Error('not implemented');
  }
}
