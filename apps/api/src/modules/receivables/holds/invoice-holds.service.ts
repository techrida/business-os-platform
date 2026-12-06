// InvoiceHoldsService: puts an issued invoice on hold, as a dispute or a plain hold, and resolves the hold with a note
// (unit C24, US-310). Reminders (C25) skip an invoice with an open hold, the aging marks it, and the customer portal
// shows "Under review" without the reason. Serves the NFRs:
// - "authorization is deny-by-default": opening and resolving need `receivables.hold.manage` (Finance and the
//   Accountant), asserted again on the invoice's customer; listing needs `ar.read`; another entity's invoice or hold
//   is a 404;
// - "one open hold per invoice": a second open is 409 invoice_hold_open, and the partial unique index
//   invoice_holds_one_open_idx keeps it under concurrency (the loser's 23505 becomes the same 409);
// - "an issued invoice is frozen": the invoice row is only read (FOR SHARE while opening), never written;
// - "who did it": the opener and resolver are the calling user; a system actor gets 403. Commands carry an
//   Idempotency-Key, and resolve an expectedVersion;
// - Finance and the order owner (the owner of the quotation the invoice's sales order came from) get one in-app notice
//   when a hold opens and when it is resolved.
import {
  type InvoiceHoldDto,
  type InvoiceHoldKind,
  type OpenInvoiceHoldBody,
  type ResolveInvoiceHoldBody,
} from '@bos/contracts';
import {
  invoiceHolds,
  invoices,
  openItemBalances,
  quotations,
  salesOrders,
  scoped,
  users,
} from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import Decimal from 'decimal.js';
import { and, desc, eq, gt, inArray, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { PROMISABLE_KINDS } from '../promises/payment-promises.service';
import { readOpenHoldInvoiceIds } from './open-holds';

type HoldRow = typeof invoiceHolds.$inferSelect;

/** The invoice fields the hold rules read. */
interface HoldInvoice {
  id: string;
  kind: string;
  status: string;
  customerPartyId: string | null;
  salesOrderId: string | null;
  number: string | null;
}

const KIND_LABEL: Record<InvoiceHoldKind, string> = { dispute: 'Dispute', on_hold: 'On hold' };

const invoiceNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Invoice not found' });

const holdNotFound = () => new NotFoundException({ code: 'not_found', message: 'Hold not found' });

const holdOpen = () =>
  new ConflictException({
    code: 'invoice_hold_open',
    message: 'This invoice already has an open hold.',
  });

/** True for a Postgres unique violation on the one-open-hold index (a concurrent second open). */
function isOneOpenViolation(error: unknown): boolean {
  const e = error as { code?: unknown; constraint?: unknown; cause?: unknown } | null;
  if (e?.code === '23505' && e.constraint === 'invoice_holds_one_open_idx') return true;
  return e?.cause !== undefined && e.cause !== error && isOneOpenViolation(e.cause);
}

@Injectable()
export class InvoiceHoldsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
  ) {}

  /**
   * Every hold on the invoice, newest first. Needs `ar.read` on the invoice's customer (the route checks it too); 404
   * for an invoice outside the acting entity. Any invoice kind and status may be listed. Read-only.
   */
  async list(scope: TxScope, actor: Actor, invoiceId: string): Promise<InvoiceHoldDto[]> {
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const invoice = await this.readInvoice(tx, scope, invoiceId, false);
        this.authz.assert('ar.read', this.customerRef(scope, invoice));
        const rows = await tx
          .select()
          .from(invoiceHolds)
          .where(
            and(
              eq(invoiceHolds.tenantId, scope.tenantId),
              eq(invoiceHolds.organizationId, scope.organizationId),
              eq(invoiceHolds.invoiceId, invoice.id),
            ),
          )
          .orderBy(desc(invoiceHolds.openedAt), desc(invoiceHolds.id));
        return this.toDtos(tx, scope, rows);
      },
      READ_ONLY,
    );
  }

  /**
   * Opens a hold and returns it (201). 404 for an invoice outside the acting entity; 409 invoice_not_open unless it is
   * an issued tax invoice or debit note that still owes money; 400 disputed_amount_too_high when the amount is more
   * than it owes; 409 invoice_hold_open when it already has an open hold. A retry with the same key replays the hold.
   */
  async open(
    scope: TxScope,
    actor: Actor,
    invoiceId: string,
    body: OpenInvoiceHoldBody,
    idempotencyKey: string,
  ): Promise<InvoiceHoldDto> {
    if (actor.kind !== 'user') {
      throw new ForbiddenException({ code: 'forbidden', reason: 'no_permission' });
    }
    try {
      return await withTx(this.db, scope, actor, async (tx) => {
        const done = await withIdempotency(
          tx,
          // The id is part of the hashed body: one key cannot replay onto another invoice.
          {
            command: 'receivables.invoice_hold.open',
            key: idempotencyKey,
            body: { invoiceId, ...body },
          },
          async () => ({
            status: 201,
            response: await this.openInTx(tx, scope, actor.id, invoiceId, body),
          }),
        );
        return done.response;
      });
    } catch (error) {
      if (isOneOpenViolation(error)) throw holdOpen();
      throw error;
    }
  }

  /**
   * Resolves the hold with a note and returns it (200). 404 for a hold outside the acting entity; 409
   * invoice_hold_resolved when it is already resolved; 409 conflict for a stale `expectedVersion`.
   */
  async resolve(
    scope: TxScope,
    actor: Actor,
    holdId: string,
    body: ResolveInvoiceHoldBody,
    idempotencyKey: string,
  ): Promise<InvoiceHoldDto> {
    if (actor.kind !== 'user') {
      throw new ForbiddenException({ code: 'forbidden', reason: 'no_permission' });
    }
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'receivables.invoice_hold.resolve',
          key: idempotencyKey,
          body: { holdId, ...body },
        },
        async () => ({
          status: 200,
          response: await this.resolveInTx(tx, scope, actor.id, holdId, body),
        }),
      );
      return done.response;
    });
  }

  /** For C25 (names/commercial/api.md:396-397). */
  openHoldInvoiceIds(
    tx: DbTransaction,
    scope: TxScope,
    invoiceIds: readonly string[],
  ): Promise<Set<string>> {
    return readOpenHoldInvoiceIds(tx, scope, invoiceIds);
  }

  private async openInTx(
    tx: DbTransaction,
    scope: TxScope,
    userId: string,
    invoiceId: string,
    body: OpenInvoiceHoldBody,
  ): Promise<InvoiceHoldDto> {
    // Shared lock: an allocation or a credit note on this invoice waits, so the open amount read below holds.
    const invoice = await this.readInvoice(tx, scope, invoiceId, true);
    this.authz.assert('receivables.hold.manage', this.customerRef(scope, invoice));

    const openAmount = await this.openAmountOf(tx, scope, invoice);
    if (openAmount === null) {
      throw new ConflictException({
        code: 'invoice_not_open',
        message:
          'Only an issued invoice or debit note with an amount still owed can be put on hold.',
      });
    }
    if (body.amountDisputed !== undefined && new Decimal(body.amountDisputed).gt(openAmount)) {
      throw new BadRequestException({
        code: 'disputed_amount_too_high',
        message: 'The disputed amount is more than the invoice owes.',
      });
    }

    const [existing] = await tx
      .select({ id: invoiceHolds.id })
      .from(invoiceHolds)
      .where(
        and(
          eq(invoiceHolds.tenantId, scope.tenantId),
          eq(invoiceHolds.organizationId, scope.organizationId),
          eq(invoiceHolds.invoiceId, invoice.id),
          eq(invoiceHolds.status, 'open'),
        ),
      )
      .limit(1);
    if (existing !== undefined) throw holdOpen();

    // A concurrent second open passes the read above and hits invoice_holds_one_open_idx here; open() turns its 23505
    // into 409 invoice_hold_open.
    const [row] = await tx
      .insert(invoiceHolds)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        invoiceId: invoice.id,
        kind: body.kind,
        reason: body.reason,
        amountDisputed: body.amountDisputed ?? null,
        openedBy: userId,
      })
      .returning();
    if (row === undefined) throw new Error('invoice hold insert returned no row');
    // The reason stays out of `after`: it is on the row, and the audit.attach row trigger records it.
    await this.audit.record(tx, {
      action: 'invoice_hold.opened',
      entityType: 'invoice_holds',
      entityId: row.id,
      after: {
        invoiceId: invoice.id,
        kind: body.kind,
        amountDisputed: body.amountDisputed ?? null,
      },
    });
    await this.notifyHold(tx, scope, invoice, 'opened', row);
    return this.toDto(tx, scope, row);
  }

  private async resolveInTx(
    tx: DbTransaction,
    scope: TxScope,
    userId: string,
    holdId: string,
    body: ResolveInvoiceHoldBody,
  ): Promise<InvoiceHoldDto> {
    const [hold] = await tx
      .select()
      .from(invoiceHolds)
      .where(scoped(scope).where(invoiceHolds, eq(invoiceHolds.id, holdId)))
      .limit(1)
      .for('update');
    if (hold === undefined) throw holdNotFound();
    const invoice = await this.readInvoice(tx, scope, hold.invoiceId, false);
    this.authz.assert('receivables.hold.manage', this.customerRef(scope, invoice));
    // Before the version check, so a second resolve answers invoice_hold_resolved rather than conflict.
    if (hold.status === 'resolved') {
      throw new ConflictException({
        code: 'invoice_hold_resolved',
        message: 'This hold is already resolved.',
      });
    }
    const now = new Date();
    const row = await updateVersioned(tx, invoiceHolds, hold.id, body.expectedVersion, {
      status: 'resolved',
      resolvedBy: userId,
      resolvedAt: now,
      resolution: body.resolution,
      updatedAt: now,
    });
    await this.audit.record(tx, {
      action: 'invoice_hold.resolved',
      entityType: 'invoice_holds',
      entityId: row.id,
      before: { status: 'open' },
      after: { status: 'resolved' },
    });
    await this.notifyHold(tx, scope, invoice, 'resolved', row);
    return this.toDto(tx, scope, row);
  }

  /** The invoice in the acting entity, FOR SHARE when `lock`; 404 when there is none. */
  private async readInvoice(
    tx: DbTransaction,
    scope: TxScope,
    invoiceId: string,
    lock: boolean,
  ): Promise<HoldInvoice> {
    const query = tx
      .select({
        id: invoices.id,
        kind: invoices.kind,
        status: invoices.status,
        customerPartyId: invoices.customerPartyId,
        salesOrderId: invoices.salesOrderId,
        number: invoices.number,
      })
      .from(invoices)
      .where(
        and(
          eq(invoices.tenantId, scope.tenantId),
          eq(invoices.organizationId, scope.organizationId),
          eq(invoices.id, invoiceId),
        ),
      )
      .limit(1);
    const [invoice] = lock ? await query.for('share') : await query;
    if (invoice === undefined) throw invoiceNotFound();
    return invoice;
  }

  /** The resource the receivables permissions judge: the invoice's customer in the acting entity. */
  private customerRef(scope: TxScope, invoice: Pick<HoldInvoice, 'customerPartyId'>) {
    return {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      ...(invoice.customerPartyId === null ? {} : { customerPartyId: invoice.customerPartyId }),
    };
  }

  /**
   * What an issued tax invoice or debit note still owes on its receivable debit, when above zero; null for any other
   * invoice (the promise rule, payment-promises.service.ts `promisable`).
   */
  private async openAmountOf(
    tx: DbTransaction,
    scope: TxScope,
    invoice: HoldInvoice,
  ): Promise<string | null> {
    if (invoice.status !== 'issued') return null;
    if (!(PROMISABLE_KINDS as readonly string[]).includes(invoice.kind)) return null;
    const [open] = await tx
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
      .limit(1);
    return open?.openAmount ?? null;
  }

  /** The DTOs of `rows`, with the opener's and resolver's names (display name, else email, else "Unnamed user"). */
  private async toDtos(
    tx: DbTransaction,
    scope: TxScope,
    rows: HoldRow[],
  ): Promise<InvoiceHoldDto[]> {
    const ids = new Set<string>();
    for (const row of rows) {
      ids.add(row.openedBy);
      if (row.resolvedBy !== null) ids.add(row.resolvedBy);
    }
    const names = new Map<string, string>();
    if (ids.size > 0) {
      const found = await tx
        .select({
          id: users.id,
          name: sql<string>`coalesce(nullif(btrim(${users.displayName}), ''), ${users.email}, 'Unnamed user')`,
        })
        .from(users)
        .where(and(eq(users.tenantId, scope.tenantId), inArray(users.id, [...ids])));
      for (const user of found) names.set(user.id, user.name);
    }
    return rows.map((row) => ({
      id: row.id,
      invoiceId: row.invoiceId,
      kind: row.kind,
      reason: row.reason,
      amountDisputed: row.amountDisputed,
      status: row.status,
      openedByName: names.get(row.openedBy) ?? 'Unnamed user',
      openedAt: row.openedAt.toISOString(),
      resolvedByName:
        row.resolvedBy === null ? null : (names.get(row.resolvedBy) ?? 'Unnamed user'),
      resolvedAt: row.resolvedAt?.toISOString() ?? null,
      resolution: row.resolution,
      version: row.version,
    }));
  }

  private async toDto(tx: DbTransaction, scope: TxScope, row: HoldRow): Promise<InvoiceHoldDto> {
    const [dto] = await this.toDtos(tx, scope, [row]);
    if (dto === undefined) throw new Error('invoice hold DTO missing');
    return dto;
  }

  /**
   * One in-app notice to every Finance user and to the order owner. An owner who is also in Finance gets one row: the
   * notification insert ignores a second (tenant, user, dedupe key).
   */
  private async notifyHold(
    tx: DbTransaction,
    scope: TxScope,
    invoice: HoldInvoice,
    event: 'opened' | 'resolved',
    hold: HoldRow,
  ): Promise<void> {
    const number = invoice.number ?? 'an invoice';
    const link = `/invoices/${invoice.id}`;
    const message =
      event === 'opened'
        ? {
            title: `Invoice ${number} was put on hold`,
            body: `${KIND_LABEL[hold.kind]}: ${hold.reason}`,
            link,
            dedupeKey: `invoice.hold_opened:${hold.id}`,
          }
        : {
            title: `The hold on invoice ${number} was resolved`,
            body: `Resolution: ${hold.resolution ?? ''}`,
            link,
            dedupeKey: `invoice.hold_resolved:${hold.id}`,
          };
    await this.notify.notifyRole(tx, 'finance', message);
    if (invoice.salesOrderId === null) return;
    const [order] = await tx
      .select({ ownerUserId: quotations.ownerUserId })
      .from(salesOrders)
      .innerJoin(
        quotations,
        and(
          eq(quotations.tenantId, salesOrders.tenantId),
          eq(quotations.organizationId, salesOrders.organizationId),
          eq(quotations.id, salesOrders.quotationId),
        ),
      )
      .where(
        and(
          eq(salesOrders.tenantId, scope.tenantId),
          eq(salesOrders.organizationId, scope.organizationId),
          eq(salesOrders.id, invoice.salesOrderId),
        ),
      )
      .limit(1);
    if (order?.ownerUserId != null) {
      await this.notify.notifyUser(tx, { ...message, userId: order.ownerUserId });
    }
  }
}
