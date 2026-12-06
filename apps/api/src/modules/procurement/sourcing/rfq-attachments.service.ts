// RfqAttachmentsService (unit S03): the files Procurement shares with the vendors invited to an RFQ. A file is a
// kernel document of owner type `rfq` (uploaded on the RFQ) or `purchase_request` (a request file marked "Share with
// vendors"); a row of rfq_attachments shares it on the RFQ. Files change only while the RFQ is open (409
// invalid_transition otherwise), another entity's RFQ is a 404, and every write runs in withIdempotency.
// rfq_attachments has the tenant rule from day one, so it is read only inside a transaction (R-07).
import type { LinkRfqFileBody, RfqAttachmentView } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { PurchaseRequestsCaller } from '../requests/purchase-requests.caller';

/** The files shared on one RFQ (or the one `onlyId`), oldest first, each with its newest non-rejected version. */
export function rfqAttachmentViews(
  _q: Db | DbTransaction,
  _scope: TxScope,
  _rfqId: string,
  _onlyId?: string,
): Promise<RfqAttachmentView[]> {
  throw new Error('not implemented');
}

/** Shares, on a new RFQ, every live file of its request marked "Share with vendors". Called by createRfq. */
export function copySharedRequestFiles(
  _tx: DbTransaction,
  _scope: TxScope,
  _input: { rfqId: string; purchaseRequestId: string; addedBy: string },
  _audit: AuditService,
): Promise<number> {
  throw new Error('not implemented');
}

@Injectable()
export class RfqAttachmentsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly documents: DocumentsService,
    private readonly caller: PurchaseRequestsCaller,
  ) {}

  list(_rfqId: string): Promise<RfqAttachmentView[]> {
    throw new Error('not implemented');
  }

  link(
    _rfqId: string,
    _body: LinkRfqFileBody,
    _idempotencyKey: string,
  ): Promise<RfqAttachmentView> {
    throw new Error('not implemented');
  }

  remove(_rfqId: string, _attachmentId: string, _idempotencyKey: string): Promise<void> {
    throw new Error('not implemented');
  }
}
