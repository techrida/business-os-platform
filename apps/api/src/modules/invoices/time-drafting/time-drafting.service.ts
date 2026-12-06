// TimeDraftingService (P7 C23): one draft tax invoice from the approved, unbilled hours of a T&M order.
// Serves the NFRs:
// - "no double effects": the order is locked first (sales order, then schedule line, then the invoice: the P3 lock
//   order), so two drafts of one order take turns; invoice_time_entries_one_live_idx is the backstop, and a 23505 on
//   it answers 409 `time_entry_already_billed`;
// - "amounts are exact": a line is the sum of each entry's round(hours * rate, 2), quantity 1; the invoice total is
//   priced by priceInvoice; the budget line (a VAT-inclusive slice of the order total) gives that total to a new
//   draw-down line in the same transaction, so the schedule sum check holds;
// - "no cost leaves": no cost column is read, stored, audited or printed.
import { type DraftFromTimeResult, type DraftInvoiceFromTimeBody } from '@bos/contracts';
import {
  BadRequestException,
  ConflictException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';

import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import type { Actor, TxScope } from '../../../platform/db/tx';
import { LedgerService } from '../../ledger/ledger.service';
import { InvoiceDraftingService } from '../invoice-drafting.service';
import { INVOICE_CLOCK, InvoiceCaller } from '../invoice-support';

export const orderNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Sales order not found' });
export const notTimeMaterial = () =>
  new ConflictException({
    code: 'not_a_time_material_order',
    message: 'This order is not billed by time.',
  });
export const noBillableTime = () =>
  new ConflictException({
    code: 'no_billable_time',
    message: 'There is no time to bill for this period.',
  });
export const budgetExceeded = (shortBy: string, currency: string) =>
  new ConflictException({
    code: 'time_budget_exceeded',
    message: 'This would go over the time budget of the order.',
    details: { shortBy, currency },
  });
export const alreadyBilled = () =>
  new ConflictException({
    code: 'time_entry_already_billed',
    message: 'Some of this time is already on an invoice.',
  });
export const badBody = (message: string) =>
  new BadRequestException({ code: 'bad_request', message });

@Injectable()
export class TimeDraftingService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
    private readonly caller: InvoiceCaller,
    private readonly ledger: LedgerService,
    @Inject(forwardRef(() => InvoiceDraftingService))
    private readonly drafting: InvoiceDraftingService,
    @Optional() @Inject(INVOICE_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  /** The route: one draft tax invoice from approved time; in its own withTx + withIdempotency. */
  fromTime(body: DraftInvoiceFromTimeBody, idempotencyKey: string): Promise<DraftFromTimeResult> {
    (void this.db, this.authz, this.caller, body, idempotencyKey);
    throw new Error('not implemented');
  }

  draftFromTime(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    body: DraftInvoiceFromTimeBody,
  ): Promise<{ invoiceId: string }> {
    (void this.ledger, this.drafting, this.clock, tx, scope, actor, body);
    throw new Error('not implemented');
  }

  /**
   * Releases the invoice's unreleased links, cancels its draw-down line and gives the amount back to the budget. 0
   * when the invoice bills no time. The caller holds the order lock.
   */
  releaseTimeEntries(
    tx: DbTransaction,
    scope: TxScope,
    invoiceId: string,
    reason: 'draft_discarded' | 'full_credit_note',
  ): Promise<number> {
    (void this.audit, tx, scope, invoiceId, reason);
    throw new Error('not implemented');
  }
}
