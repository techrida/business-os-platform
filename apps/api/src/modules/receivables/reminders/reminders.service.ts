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
import { randomUUID } from 'node:crypto';

import {
  COMMERCIAL_ERROR_CODES,
  type InvoiceReminderDto,
  type ReminderPreview,
  type SendReminderBody,
} from '@bos/contracts';
import { invoiceReminders, invoices, openItemBalances, outbox, users } from '@bos/db';
import { formatMoney } from '@bos/locale';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { and, desc, eq, gt, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import { RoleCache } from '../../../platform/authz/role-cache';
import { CoreConfig } from '../../../platform/config/config';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { renderEmail } from '../../../platform/notify/templates';
import { readSetting } from '../../../platform/settings/settings.service';
import { PROMISABLE_KINDS } from '../promises/payment-promises.service';
import { PartyContactsService } from '../../parties/party-contacts.service';
import { kathmanduDay } from '../receivables.rules';
import { RECEIVABLES_CLOCK } from '../receivables.service';
import { maskEmail } from './reminder-decision';
import { readReminderFacts, readReminderRecipients } from './reminder-recipients';

/** Sample data for the preview: the same values as the template tests (units/C00.md Step 7). */
export const REMINDER_PREVIEW_SAMPLE = {
  customerName: 'Sample Customer',
  invoiceCount: '2',
  invoiceNumbers: 'INV-2082/83-00011, INV-2082/83-00012',
  totalDue: 'NPR 45,200.00',
  oldestDueDate: '2026-11-30',
  linkPath: '/invoices/',
} as const;

const invoiceNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Invoice not found' });

type ConflictCode =
  'reminders_switched_off' | 'invoice_on_hold' | 'no_reminder_recipient' | 'customer_opted_out';

/** A 409 with the message C00 registered for the code. */
const conflict = (code: ConflictCode) =>
  new ConflictException({ code, message: COMMERCIAL_ERROR_CODES[code].message });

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
    private readonly partyContacts: PartyContactsService,
    private readonly config: CoreConfig,
    @Optional()
    @Inject(RECEIVABLES_CLOCK)
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** The invoice's reminder log, newest first. Needs `ar.read` on the invoice's customer; 404 outside the entity. */
  list(scope: TxScope, actor: Actor, invoiceId: string): Promise<InvoiceReminderDto[]> {
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [invoice] = await tx
          .select({ id: invoices.id, customerPartyId: invoices.customerPartyId })
          .from(invoices)
          .where(
            and(
              eq(invoices.tenantId, scope.tenantId),
              eq(invoices.organizationId, scope.organizationId),
              eq(invoices.id, invoiceId),
            ),
          )
          .limit(1);
        if (invoice === undefined) throw invoiceNotFound();
        this.authz.assert('ar.read', {
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          customerPartyId: invoice.customerPartyId,
        });
        const rows = await tx
          .select({ row: invoiceReminders, sentByName: users.displayName })
          .from(invoiceReminders)
          .leftJoin(
            users,
            and(
              eq(users.id, invoiceReminders.sentBy),
              eq(users.tenantId, invoiceReminders.tenantId),
            ),
          )
          .where(
            and(
              eq(invoiceReminders.tenantId, scope.tenantId),
              eq(invoiceReminders.organizationId, scope.organizationId),
              eq(invoiceReminders.invoiceId, invoiceId),
            ),
          )
          .orderBy(desc(invoiceReminders.createdAt), desc(invoiceReminders.id));
        return rows.map((r) => toInvoiceReminderDto(r.row, r.sentByName));
      },
      READ_ONLY,
    );
  }

  /**
   * Sends one reminder email about the invoice to every recipient (201). 404 outside the entity; 409
   * invoice_not_open, reminders_switched_off, invoice_on_hold (no reason given), customer_opted_out or
   * no_reminder_recipient. A retry with the same key replays the stored answer and queues no second email.
   */
  async send(
    scope: TxScope,
    actor: Actor,
    invoiceId: string,
    body: SendReminderBody,
    idempotencyKey: string,
  ): Promise<InvoiceReminderDto> {
    if (actor.kind !== 'user') {
      throw new ForbiddenException({ code: 'forbidden', reason: 'no_permission' });
    }
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        // The id is part of the hashed body: one key cannot replay onto another invoice.
        {
          command: 'receivables.invoice_reminder.send',
          key: idempotencyKey,
          body: { invoiceId, ...body },
        },
        async () => ({
          status: 201,
          response: await this.sendInTx(tx, scope, actor.id, invoiceId, body),
        }),
      );
      return done.response;
    });
  }

  /** The reminder email with sample data, and whether the switch is on (Finance cannot read the switch itself). */
  async preview(scope: TxScope, actor: Actor): Promise<ReminderPreview> {
    const switchOn = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => (await readSetting(tx, scope, 'outbound.payment_reminders')).value === true,
      READ_ONLY,
    );
    const rendered = renderEmail('invoice.reminder', REMINDER_PREVIEW_SAMPLE, {
      workspaceUrl: this.config.WORKSPACE_PUBLIC_URL,
      portalUrl: this.config.PORTAL_PUBLIC_URL,
    });
    return { subject: rendered.subject, text: rendered.text, switchOn };
  }

  private async sendInTx(
    tx: DbTransaction,
    scope: TxScope,
    userId: string,
    invoiceId: string,
    body: SendReminderBody,
  ): Promise<InvoiceReminderDto> {
    const [invoice] = await tx
      .select({
        id: invoices.id,
        kind: invoices.kind,
        status: invoices.status,
        customerPartyId: invoices.customerPartyId,
        number: invoices.number,
        currency: invoices.currency,
        dueDate: invoices.dueDate,
      })
      .from(invoices)
      .where(
        and(
          eq(invoices.tenantId, scope.tenantId),
          eq(invoices.organizationId, scope.organizationId),
          eq(invoices.id, invoiceId),
        ),
      )
      .limit(1)
      .for('update');
    if (invoice === undefined) throw invoiceNotFound();
    this.authz.assert('receivables.reminder.send', {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      customerPartyId: invoice.customerPartyId,
    });

    const open =
      invoice.status === 'issued' &&
      (PROMISABLE_KINDS as readonly string[]).includes(invoice.kind) &&
      invoice.customerPartyId !== null
        ? (
            await tx
              .select({ openAmount: openItemBalances.openAmount })
              .from(openItemBalances)
              .where(
                and(
                  eq(openItemBalances.tenantId, scope.tenantId),
                  eq(openItemBalances.organizationId, scope.organizationId),
                  eq(openItemBalances.sourceId, invoice.id),
                  sql`${openItemBalances.sourceType} = ${invoice.kind}`,
                  eq(openItemBalances.side, 'receivable'),
                  eq(openItemBalances.direction, 'debit'),
                  gt(openItemBalances.openAmount, '0'),
                ),
              )
              .limit(1)
          )[0]
        : undefined;
    const customer = invoice.customerPartyId;
    if (open === undefined || customer === null) {
      throw new ConflictException({
        code: 'invoice_not_open',
        message:
          'Only an issued invoice or debit note with an amount still owed can get a reminder.',
      });
    }

    if ((await readSetting(tx, scope, 'outbound.payment_reminders')).value !== true) {
      throw conflict('reminders_switched_off');
    }
    const facts = await readReminderFacts(tx, scope, customer, [invoice.id]);
    const onHold = facts.openHoldIds.has(invoice.id);
    if (onHold && body.overrideReason === undefined) throw conflict('invoice_on_hold');
    if (facts.optedOut) throw conflict('customer_opted_out');
    const recipients = await readReminderRecipients(
      tx,
      scope,
      this.roles,
      customer,
      this.partyContacts,
    );
    const first = recipients[0];
    if (first === undefined) throw conflict('no_reminder_recipient');

    const rowId = randomUUID();
    const today = kathmanduDay(this.clock());
    const dedupeOf = (emailNorm: string) => `invoice.reminder.manual:${rowId}:${emailNorm}`;
    for (const r of recipients) {
      await this.notify.notifyEmail(tx, {
        toEmail: r.email,
        template: 'invoice.reminder',
        data: {
          customerName: facts.customerName,
          invoiceCount: '1',
          invoiceNumbers: invoice.number ?? '',
          totalDue: formatMoney(open.openAmount, invoice.currency),
          oldestDueDate: invoice.dueDate ?? today,
          linkPath: '/invoices/',
        },
        dedupeKey: dedupeOf(r.emailNorm),
      });
    }
    const [mail] = await tx
      .select({ id: outbox.id })
      .from(outbox)
      .where(
        and(eq(outbox.tenantId, scope.tenantId), eq(outbox.dedupeKey, dedupeOf(first.emailNorm))),
      )
      .limit(1);

    const [row] = await tx
      .insert(invoiceReminders)
      .values({
        id: rowId,
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        invoiceId: invoice.id,
        stepKey: 'manual',
        dueOn: today,
        state: 'sent',
        skipReason: null,
        outboxId: mail?.id ?? null,
        recipients: recipients.map((r) => ({ name: r.name, emailMasked: maskEmail(r.email) })),
        sentBy: userId,
        overrideReason: onHold ? (body.overrideReason ?? null) : null,
        collectionActivityId: null,
      })
      .returning();
    if (row === undefined) throw new Error('invoice reminder insert returned no row');
    // Counts and flags only: never an email address or the reason text.
    await this.audit.record(tx, {
      action: 'invoice_reminder.sent',
      entityType: 'invoice_reminders',
      entityId: rowId,
      after: {
        invoiceId: invoice.id,
        stepKey: 'manual',
        recipientCount: recipients.length,
        overridden: row.overrideReason !== null,
      },
    });
    const [sender] = await tx
      .select({ displayName: users.displayName })
      .from(users)
      .where(and(eq(users.tenantId, scope.tenantId), eq(users.id, userId)))
      .limit(1);
    return toInvoiceReminderDto(row, sender?.displayName ?? null);
  }
}
