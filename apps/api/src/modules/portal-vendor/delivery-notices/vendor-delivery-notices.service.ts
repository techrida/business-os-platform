// Vendor delivery notices (P7 unit S08). Filled in by the next step.
import type { Readable } from 'node:stream';

import type {
  DocumentVersionDto,
  VendorDeliveryNoticeView,
  VendorDeliveryOrderLines,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import type { TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { VendorPortalCaller } from '../../portal/vendor-portal.caller';
import type { CreatedPortalFile, InboxCaller } from '../inbox/portal-vendor-inbox.service';

const notImplemented = (): never => {
  throw new Error('not implemented');
};

@Injectable()
export class VendorDeliveryNoticesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly documents: DocumentsService,
    private readonly audit: AuditService,
    private readonly caller: VendorPortalCaller,
    private readonly notify: NotifyService,
  ) {}

  createFile(_who: InboxCaller, _body: unknown): Promise<CreatedPortalFile> {
    return notImplemented();
  }

  receiveFile(
    _who: InboxCaller,
    _documentId: string,
    _versionId: string,
    _src: Readable,
    _contentLength: number,
  ): Promise<DocumentVersionDto> {
    return notImplemented();
  }

  submit(_who: InboxCaller, _body: unknown, _idempotencyKey: string): Promise<VendorDeliveryNoticeView> {
    return notImplemented();
  }

  listForVendor(
    _who: InboxCaller,
    _query: unknown,
  ): Promise<{ rows: VendorDeliveryNoticeView[]; total: number }> {
    return notImplemented();
  }

  withdraw(_who: InboxCaller, _id: string, _idempotencyKey: string): Promise<VendorDeliveryNoticeView> {
    return notImplemented();
  }

  orderLines(_who: InboxCaller, _purchaseOrderId: string): Promise<VendorDeliveryOrderLines> {
    return notImplemented();
  }

  listForPurchaseOrder(_purchaseOrderId: string): Promise<VendorDeliveryNoticeView[]> {
    return notImplemented();
  }

  markReceived(
    _tx: DbTransaction,
    _scope: TxScope,
    _noticeId: string,
    _receiptId: string,
  ): Promise<void> {
    return notImplemented();
  }
}
