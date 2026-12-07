// Vendor emails (unit S02): the RFQ invitation (opened, or its deadline moved) and each issued PO version, behind the
// company switch "Emails to vendors"; the purchase_order.issued event; and the notices the RFQ and PO reads show.
import type { VendorEmailNotice } from '@bos/contracts';
import { organizations, outbox } from '@bos/db';
import { Injectable, Optional } from '@nestjs/common';
import { and, eq, like } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import type { Db, DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { EventsService } from '../../platform/events/events.service';
import { NotifyService } from '../../platform/notify/notify.service';
import { reminderEmailDedupeKey } from './orders/acknowledgement/po-acknowledgement.rules';
import { PO_AUDIT_ENTITY } from './orders/purchase-order.rules';
import { kathmanduDay } from '../quotations/reference/reference.types';
import { RFQ_AUDIT_ENTITY } from './sourcing/sourcing.rules';
import {
  kathmanduDeadline,
  noticeFromRows,
  recipientKey,
  type OutboxNoticeRow,
} from './vendor-notices.rules';
import { resolveVendorRecipients, vendorEmailsEnabled } from './vendor-recipients';

type PoEmailTemplate = 'procurement.po_issued' | 'procurement.po_amended';

/** Version 1 is the issue; every later version is an amendment. */
const poTemplateOf = (versionNo: number): PoEmailTemplate =>
  versionNo === 1 ? 'procurement.po_issued' : 'procurement.po_amended';

@Injectable()
export class VendorNoticesService {
  constructor(
    private readonly notify: NotifyService,
    private readonly audit: AuditService,
    // Optional and defaulted: a hand-built service (the tests) still publishes. EventsService holds no state.
    @Optional() private readonly events: EventsService = new EventsService(),
  ) {}

  /** Emails each vendor of `vendorIds` about RFQ `rfq` (opened, or its deadline moved to `rfq.deadline`). */
  async rfqInvited(
    tx: DbTransaction,
    scope: TxScope,
    rfq: { id: string; number: string; deadline: Date },
    vendorIds: readonly string[],
  ): Promise<void> {
    if (!(await vendorEmailsEnabled(tx, scope))) return;
    const buyer = await this.buyerName(tx, scope);
    const deadline = kathmanduDeadline(rfq.deadline);
    const deadlineKey = rfq.deadline.toISOString();
    // One after another: a transaction is one connection.
    for (const vendorId of vendorIds) {
      const r = await resolveVendorRecipients(tx, scope, vendorId);
      if (r.emails.length === 0) continue;
      for (const email of r.emails) {
        await this.notify.notifyEmail(tx, {
          toEmail: email,
          template: 'procurement.rfq_invited',
          data: {
            rfqNumber: rfq.number,
            buyerName: buyer,
            deadline,
            linkPath: `/vendor/rfqs/${rfq.id}`,
          },
          dedupeKey: `rfq:${rfq.id}:invited:${vendorId}:${deadlineKey}:${recipientKey(email, r.usedPrimaryContact)}`,
        });
      }
      await this.audit.record(tx, {
        action: 'procurement.rfq.invitation_emailed',
        entityType: RFQ_AUDIT_ENTITY,
        entityId: rfq.id,
        meta: {
          vendorId,
          recipientCount: r.emails.length,
          usedPrimaryContact: r.usedPrimaryContact,
        },
      });
    }
  }

  /** Version `po.currentVersion` of a PO now exists: emails the vendor and publishes purchase_order.issued. */
  async purchaseOrderVersion(
    tx: DbTransaction,
    scope: TxScope,
    po: { id: string; number: string; vendorId: string; currency: string; currentVersion: number },
    total: string,
  ): Promise<void> {
    // Always, also when the switch is off: the event is for outside systems, not an email.
    await this.events.publish(tx, {
      type: 'purchase_order.issued',
      entityId: po.id,
      payload: {
        purchaseOrderId: po.id,
        number: po.number,
        versionNo: po.currentVersion,
        vendorId: po.vendorId,
        currency: po.currency,
        total,
      },
    });
    if (!(await vendorEmailsEnabled(tx, scope))) return;
    const template = poTemplateOf(po.currentVersion);
    const data: Record<string, string> = {
      poNumber: po.number,
      buyerName: await this.buyerName(tx, scope),
      linkPath: `/vendor/purchase-orders/${po.id}`,
      ...(template === 'procurement.po_amended' ? { versionNo: String(po.currentVersion) } : {}),
    };
    const r = await resolveVendorRecipients(tx, scope, po.vendorId);
    if (r.emails.length === 0) return;
    for (const email of r.emails) {
      await this.notify.notifyEmail(tx, {
        toEmail: email,
        template,
        data,
        dedupeKey: `purchase_order:${po.id}:issued_email:${po.currentVersion}:${recipientKey(email, r.usedPrimaryContact)}`,
      });
    }
    await this.audit.record(tx, {
      action: 'procurement.po.emailed',
      entityType: PO_AUDIT_ENTITY,
      entityId: po.id,
      meta: {
        template,
        versionNo: po.currentVersion,
        recipientCount: r.emails.length,
        usedPrimaryContact: r.usedPrimaryContact,
      },
    });
  }

  /** The acknowledgement reminder of one PO version to the vendor's recipients. Returns the number of emails written (0 with the switch off). */
  async purchaseOrderAckReminder(
    tx: DbTransaction,
    scope: TxScope,
    po: { id: string; number: string; vendorId: string; versionNo: number },
    issuedAt: Date,
    emailsOn: boolean,
  ): Promise<number> {
    // The caller reads the switch: this method reads no setting.
    if (!emailsOn) return 0;
    const buyer = await this.buyerName(tx, scope);
    const r = await resolveVendorRecipients(tx, scope, po.vendorId);
    for (const email of r.emails) {
      await this.notify.notifyEmail(tx, {
        toEmail: email,
        template: 'procurement.po_ack_reminder',
        data: {
          poNumber: po.number,
          buyerName: buyer,
          issuedOn: kathmanduDay(issuedAt),
          linkPath: `/vendor/purchase-orders/${po.id}`,
        },
        dedupeKey: reminderEmailDedupeKey(
          po.id,
          po.versionNo,
          recipientKey(email, r.usedPrimaryContact),
        ),
      });
    }
    return r.emails.length;
  }

  /** The RFQ invitation notice of each vendor, by vendor id. */
  async rfqNotices(
    q: Db | DbTransaction,
    scope: TxScope,
    rfqId: string,
    vendorIds: readonly string[],
  ): Promise<Map<string, VendorEmailNotice>> {
    const enabled = await vendorEmailsEnabled(q, scope);
    const rows = await this.outboxRows(
      q,
      scope,
      'procurement.rfq_invited',
      `rfq:${rfqId}:invited:`,
    );
    const notices = new Map<string, VendorEmailNotice>();
    for (const vendorId of vendorIds) {
      const prefix = `rfq:${rfqId}:invited:${vendorId}:`;
      notices.set(
        vendorId,
        noticeFromRows(
          'procurement.rfq_invited',
          rows.filter((r) => r.dedupeKey.startsWith(prefix)),
          enabled,
        ),
      );
    }
    return notices;
  }

  /** The notice of the current version's email of a PO. */
  async purchaseOrderNotice(
    q: Db | DbTransaction,
    scope: TxScope,
    poId: string,
    currentVersion: number,
  ): Promise<VendorEmailNotice> {
    const enabled = await vendorEmailsEnabled(q, scope);
    const template = poTemplateOf(currentVersion);
    const rows = await this.outboxRows(
      q,
      scope,
      template,
      `purchase_order:${poId}:issued_email:${currentVersion}:`,
    );
    return noticeFromRows(template, rows, enabled);
  }

  /** Outbox rows of `template` in the acting company whose dedupe key starts with `prefix` (ids hold no `%` or `_`). */
  private async outboxRows(
    q: Db | DbTransaction,
    scope: TxScope,
    template: 'procurement.rfq_invited' | PoEmailTemplate,
    prefix: string,
  ): Promise<OutboxNoticeRow[]> {
    return await q
      .select({ dedupeKey: outbox.dedupeKey, createdAt: outbox.createdAt })
      .from(outbox)
      .where(
        and(
          eq(outbox.tenantId, scope.tenantId),
          eq(outbox.organizationId, scope.organizationId),
          eq(outbox.template, template),
          like(outbox.dedupeKey, `${prefix}%`),
        ),
      );
  }

  /** The acting company's legal name, as the email names the buyer; '' when absent. */
  private async buyerName(tx: DbTransaction, scope: TxScope): Promise<string> {
    const [org] = await tx
      .select({ legalName: organizations.legalName })
      .from(organizations)
      .where(
        and(eq(organizations.tenantId, scope.tenantId), eq(organizations.id, scope.organizationId)),
      );
    return org?.legalName ?? '';
  }
}
