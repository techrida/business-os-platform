// RemindersService: the payment reminder log of an invoice and the reminder Finance sends by hand (unit C25, US-310).
// Serves the NFRs:
// - "no email while the company says no": the switch outbound.payment_reminders (off by default) stops every email; a
//   manual send while it is off is 409 reminders_switched_off and writes nothing;
// - "a manual send is Finance's choice": it skips the promise and proof rules on purpose, but keeps the hold rule (a
//   reason is needed while the invoice has an open hold), the customer's opt-out and the recipient rule;
// - "authorization is deny-by-default": the log needs `ar.read`, the send `receivables.reminder.send`, both asserted
//   on the invoice's customer; another entity's invoice is a 404; a system actor cannot send (403);
// - "no address in the log": a reminder row keeps the names and masked emails only; the audit never holds either.
// The 15-minute job that sends the automatic steps lives in reminders.sweeper.ts.
import {
  type InvoiceReminderDto,
  type ReminderPreview,
  type SendReminderBody,
} from '@bos/contracts';
import { type invoiceReminders } from '@bos/db';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import { RoleCache } from '../../../platform/authz/role-cache';
import { CoreConfig } from '../../../platform/config/config';
import { DB, type Db } from '../../../platform/db/db.module';
import { type Actor, type TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { RECEIVABLES_CLOCK } from '../receivables.service';

/** Sample data for the preview: the same values as the template tests (units/C00.md Step 7). */
export const REMINDER_PREVIEW_SAMPLE = {
  customerName: 'Sample Customer',
  invoiceCount: '2',
  invoiceNumbers: 'INV-2082/83-00011, INV-2082/83-00012',
  totalDue: 'NPR 45,200.00',
  oldestDueDate: '2026-11-30',
  linkPath: '/invoices/',
} as const;

/** The DTO of a stored row; sentByName is the sender's display name (null for the job). */
export function toInvoiceReminderDto(
  row: typeof invoiceReminders.$inferSelect,
  sentByName: string | null,
): InvoiceReminderDto {
  return {
    id: row.id,
    stepKey: row.stepKey,
    dueOn: row.dueOn,
    state: row.state,
    skipReason: row.skipReason ?? null,
    recipients: row.recipients,
    sentByName: row.sentBy === null ? null : (sentByName ?? 'Unknown user'),
    overrideReason: row.overrideReason,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class RemindersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly roles: RoleCache,
    private readonly config: CoreConfig,
    @Optional()
    @Inject(RECEIVABLES_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** The invoice's reminder log, newest first. Needs `ar.read` on the invoice's customer; 404 outside the entity. */
  list(_scope: TxScope, _actor: Actor, _invoiceId: string): Promise<InvoiceReminderDto[]> {
    throw new Error('not implemented');
  }

  /**
   * Sends one reminder email about the invoice to every recipient (201). 404 outside the entity; 409
   * invoice_not_open, reminders_switched_off, invoice_on_hold (no reason given), customer_opted_out or
   * no_reminder_recipient. A retry with the same key replays the stored answer and queues no second email.
   */
  send(
    _scope: TxScope,
    _actor: Actor,
    _invoiceId: string,
    _body: SendReminderBody,
    _idempotencyKey: string,
  ): Promise<InvoiceReminderDto> {
    throw new Error('not implemented');
  }

  /** The reminder email with sample data, and whether the switch is on (Finance cannot read the switch itself). */
  preview(_scope: TxScope, _actor: Actor): Promise<ReminderPreview> {
    throw new Error('not implemented');
  }
}
