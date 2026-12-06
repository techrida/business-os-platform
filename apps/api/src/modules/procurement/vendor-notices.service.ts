// Vendor emails (unit S02): the RFQ invitation (opened, or its deadline moved) and each issued PO version, behind the
// company switch "Emails to vendors"; the purchase_order.issued event; and the notices the RFQ and PO reads show.
import type { VendorEmailNotice } from '@bos/contracts';
import { Injectable, Optional } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import type { Db, DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { EventsService } from '../../platform/events/events.service';
import { NotifyService } from '../../platform/notify/notify.service';
import { SettingsService } from '../../platform/settings/settings.service';

@Injectable()
export class VendorNoticesService {
  constructor(
    private readonly notify: NotifyService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    // Optional and defaulted: a hand-built service (the tests) still publishes. EventsService holds no state.
    @Optional() private readonly events: EventsService = new EventsService(),
  ) {}

  /** Emails each vendor of `vendorIds` about RFQ `rfq` (opened, or its deadline moved to `rfq.deadline`). */
  rfqInvited(
    tx: DbTransaction,
    scope: TxScope,
    rfq: { id: string; number: string; deadline: Date },
    vendorIds: readonly string[],
  ): Promise<void> {
    void [tx, scope, rfq, vendorIds, this.notify, this.settings, this.audit];
    throw new Error('not implemented');
  }

  /** Version `po.currentVersion` of a PO now exists: emails the vendor and publishes purchase_order.issued. */
  purchaseOrderVersion(
    tx: DbTransaction,
    scope: TxScope,
    po: { id: string; number: string; vendorId: string; currency: string; currentVersion: number },
    total: string,
  ): Promise<void> {
    void [tx, scope, po, total, this.events];
    throw new Error('not implemented');
  }

  /** The RFQ invitation notice of each vendor, by vendor id. */
  rfqNotices(
    q: Db | DbTransaction,
    scope: TxScope,
    rfqId: string,
    vendorIds: readonly string[],
  ): Promise<Map<string, VendorEmailNotice>> {
    void [q, scope, rfqId, vendorIds];
    throw new Error('not implemented');
  }

  /** The notice of the current version's email of a PO. */
  purchaseOrderNotice(
    q: Db | DbTransaction,
    scope: TxScope,
    poId: string,
    currentVersion: number,
  ): Promise<VendorEmailNotice> {
    void [q, scope, poId, currentVersion];
    throw new Error('not implemented');
  }
}
