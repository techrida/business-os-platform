// PayoutsService: payments the company made (P7 unit F11; decision card A-12 option (a)). One person with
// `payables.payout.record` records a payment against an approved request; a different person with
// `payables.payout.confirm` confirms it (the sole eligible Founder may confirm alone, with a reason). Only the confirm
// numbers the payout (PV), freezes its NPR snapshot and, through the payee handler, settles the bills.
// Every command runs in withTx -> withIdempotency; status moves go through updateVersioned.
// Lock order (spec section 8): payout -> payment request -> vendor bills (ascending id) -> open items -> number_series.
import type { Readable } from 'node:stream';

import {
  type AddPayoutProofBody,
  type ConfirmPayoutBody,
  type DocumentVersionDto,
  type PayoutDetailDto,
  type PayoutDto,
  type PayoutListQuery,
  type PayoutProofFileBody,
  type RecordPayoutBody,
  type RejectPayoutBody,
  type ReversePayoutBody,
  type UpdatePayoutBody,
  type WithdrawPayoutBody,
} from '@bos/contracts';
import {
  cashAccounts,
  cheques,
  companyBankAccounts,
  documents,
  documentVersions,
  paymentRequestLines,
  paymentRequests,
  payoutBatches,
  payoutLines,
  payoutProofs,
  payouts,
  scoped,
  vendors,
  type PayoutLineRow,
  type PayoutPayeeKind,
  type PayoutRow,
} from '@bos/db';
import { moneyToString, parseDecimal, roundMoney } from '@bos/money-rules';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNull,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { AuthzService } from '../../platform/authz/authz.service';
import { can } from '../../platform/authz/can';
import { liveGrantsOf } from '../../platform/authz/live-grants';
import type { Principal } from '../../platform/authz/principal';
import { RoleCache } from '../../platform/authz/role-cache';
import { isSoleEligible, otherEligibleUsers } from '../../platform/authz/sole-eligible';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../platform/db/idempotency';
import { withTx, type Actor, type TxScope, READ_ONLY } from '../../platform/db/tx';
import { DocumentsService } from '../../platform/documents/documents.service';
import { EventsService } from '../../platform/events/events.service';
import { NotifyService } from '../../platform/notify/notify.service';
import { MoneyService } from '../../platform/settings/money.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import { SqlUsersStore } from '../../platform/users/users.store';
import { LedgerService } from '../ledger/ledger.service';
import { checkAdvancePayoutLines } from '../payables/payment-requests/advance.rules';
import { isSourceReconciled, PAYOUT_SOURCE_TYPES } from '../bank/reconciliations/reconciled-source';
import { PAYOUT_OWNER_TYPE } from './payout-owner.policy';
import { PayoutReadService } from './payout-read.service';
import { redactPayout } from './payout-redaction';
import {
  bankReferenceKey,
  checkPayoutLines,
  LIVE_PAYOUT_STATUSES,
  PAYABLE_REQUEST_STATUSES,
  payoutTotal,
  proofLinkVerdict,
  type PayoutProofOwner,
  type RequestLineLeft,
} from './payout.rules';
import { PayoutError } from './payout.errors';
import { PayoutsCaller } from './payouts.caller';

export { PAYOUT_ERROR_CODES, PayoutError, type PayoutErrorCode } from './payout.errors';

export const PAYOUTS_CLOCK = Symbol('PAYOUTS_CLOCK');
export const PAYOUT_AUDIT_ENTITY = 'payouts';
export const PAYOUT_SERIES = 'PV';

export interface PayoutPayeeDescriber {
  /** Display name per payout id; a payout left out shows no name. */
  payeeNames(
    tx: DbTransaction,
    scope: TxScope,
    payouts: readonly PayoutRow[],
  ): Promise<Map<string, string>>;
  /** Label per payout line id (for example a claim number). */
  lineLabels(
    tx: DbTransaction,
    scope: TxScope,
    lines: readonly PayoutLineRow[],
  ): Promise<Map<string, string>>;
}

export interface PayoutPayeeHandler {
  payeeKind: PayoutPayeeKind;
  onConfirmed(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payout: PayoutRow,
    lines: PayoutLineRow[],
  ): Promise<void>;
  onReversed(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payout: PayoutRow,
    lines: PayoutLineRow[],
    reason: string,
  ): Promise<void>;
  /** The owner a proof of this payout must have (R-15). Absent: owner type `payout`, the payment request id. F16 and F32 answer it. */
  proofOwner?(payout: PayoutRow): PayoutProofOwner;
  /** Runs inside reject and withdraw, after the status change. */
  onReleased?(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payout: PayoutRow,
    lines: PayoutLineRow[],
  ): Promise<void>;
  describer?: PayoutPayeeDescriber;
}

type CheckedPayoutLine = {
  lineNo: number;
  sourceKind: 'payment_request_line' | 'advance';
  paymentRequestLineId: string | null;
  openItemId: string | null;
  amount: string;
};

const notFound = (message = 'Payment not found') =>
  new NotFoundException({ code: 'not_found', message });
const conflict = (code: string, message: string) => new ConflictException({ code, message });
const unprocessable = (code: string, message: string) =>
  new UnprocessableEntityException({ code, message });
const staleVersion = () =>
  conflict('conflict', 'This payment was changed by someone else; reload it and try again');
const invalidTransition = (status: string, verb: string) =>
  conflict('invalid_transition', `A ${status} payment cannot be ${verb}`);

/** 403 for a recorder who confirms their own payout and is not the sole eligible Founder (A-12). */
export const selfVerification = () =>
  new ForbiddenException({
    code: 'forbidden',
    reason: 'separation_of_duties',
    message: 'The person who recorded a payment cannot confirm it',
  });

/** 403 for an update or withdraw by someone other than the recorder. */
export const notRecorder = () =>
  new ForbiddenException({
    code: 'forbidden',
    reason: 'not_recorder',
    message: 'Only the person who recorded this payment can change or withdraw it',
  });

const proofInvalid = () =>
  new PayoutError(
    'PAYOUT_PROOF_INVALID',
    'Every proof must be a file uploaded for this payment request and not used by another payment',
  );

/** `bankReferenceKey` in SQL: runs of white space become one space, then trim and lower case. */
const referenceKeySql = (value: SQL) =>
  sql`lower(btrim(regexp_replace(${value}, '[[:space:]]+', ' ', 'g')))`;

type RequestRow = typeof paymentRequests.$inferSelect;

@Injectable()
export class PayoutsService {
  private readonly handlers = new Map<PayoutPayeeKind, PayoutPayeeHandler>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly authz: AuthzService,
    private readonly caller: PayoutsCaller,
    private readonly documents: DocumentsService,
    private readonly events: EventsService,
    private readonly ledger: LedgerService,
    private readonly money: MoneyService,
    private readonly notify: NotifyService,
    private readonly numbering: NumberingService,
    private readonly read: PayoutReadService,
    @Optional() private readonly roleCache: RoleCache = new RoleCache(db),
    @Optional() @Inject(PAYOUTS_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  registerPayeeHandler(handler: PayoutPayeeHandler): void {
    if (this.handlers.has(handler.payeeKind)) {
      throw new Error(`payee handler ${handler.payeeKind} registered twice`);
    }
    this.handlers.set(handler.payeeKind, handler);
    if (handler.describer) this.read.registerDescriber(handler.payeeKind, handler.describer);
  }

  // --------------------------------------------------------------------------------------------- reads

  async list(query: PayoutListQuery): Promise<{ rows: PayoutDto[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    assertMayRead(principal);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const q = query.q?.trim();
        const pattern = q ? `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : undefined;
        const where = scoped(scope).where(
          payouts,
          and(
            query.status !== undefined && query.status.length > 0
              ? inArray(payouts.status, [...query.status])
              : undefined,
            query.payeeKind ? eq(payouts.payeeKind, query.payeeKind) : undefined,
            query.vendorId ? eq(payouts.vendorId, query.vendorId) : undefined,
            query.paymentRequestId
              ? eq(payouts.paymentRequestId, query.paymentRequestId)
              : undefined,
            query.batchId ? eq(payouts.batchId, query.batchId) : undefined,
            query.from ? gte(payouts.paidOn, query.from) : undefined,
            query.to ? lte(payouts.paidOn, query.to) : undefined,
            pattern
              ? or(
                  ilike(payouts.number, pattern),
                  ilike(payouts.bankReference, pattern),
                  ilike(vendors.legalName, pattern),
                )
              : undefined,
          ),
        );
        const vendorJoin = and(
          eq(vendors.tenantId, payouts.tenantId),
          eq(vendors.id, payouts.vendorId),
        );
        const [{ total } = { total: 0 }] = await tx
          .select({ total: count() })
          .from(payouts)
          .leftJoin(vendors, vendorJoin)
          .where(where);
        const rows = await tx
          .select({ payout: payouts })
          .from(payouts)
          .leftJoin(vendors, vendorJoin)
          .where(where)
          .orderBy(desc(payouts.paidOn), desc(payouts.createdAt), desc(payouts.id))
          .limit(query.limit)
          .offset(query.offset);
        const lineKindsByPayout = new Map<string, PayoutLineRow['sourceKind'][]>();
        if (rows.length > 0) {
          const lineKinds = await tx
            .select({ payoutId: payoutLines.payoutId, sourceKind: payoutLines.sourceKind })
            .from(payoutLines)
            .where(
              scoped(scope).where(
                payoutLines,
                inArray(
                  payoutLines.payoutId,
                  rows.map((r) => r.payout.id),
                ),
              ),
            );
          for (const line of lineKinds) {
            const kinds = lineKindsByPayout.get(line.payoutId) ?? [];
            kinds.push(line.sourceKind);
            lineKindsByPayout.set(line.payoutId, kinds);
          }
        }
        const dtos = await this.read.toDto(
          tx,
          scope,
          rows.map((r) => r.payout),
        );
        return {
          rows: dtos
            .map((dto) => redactPayout(principal, dto, lineKindsByPayout.get(dto.id) ?? []))
            .filter((dto): dto is PayoutDto => dto !== null),
          total,
        };
      },
      READ_ONLY,
    );
  }

  async get(id: string): Promise<PayoutDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    assertMayRead(principal);
    const detail = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => await this.read.detail(tx, scope, id),
      READ_ONLY,
    );
    if (detail === undefined) throw notFound();
    const shown = redactPayout(
      principal,
      detail,
      detail.lines.map((l) => l.sourceKind),
    );
    if (shown === null) throw notFound();
    return shown;
  }

  // --------------------------------------------------------------------------------------- proof files

  async createProofFile(
    body: PayoutProofFileBody,
    idempotencyKey: string,
  ): Promise<{ documentId: string; versionId: string; uploadPath: string }> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command: 'payables.payout.proof_file', key: idempotencyKey, body },
        async () => {
          const [request] = await tx
            .select({ status: paymentRequests.status })
            .from(paymentRequests)
            .where(
              scoped(scope).where(paymentRequests, eq(paymentRequests.id, body.paymentRequestId)),
            );
          if (request === undefined) throw notFound('Payment request not found');
          if (!isPayable(request.status)) throw notPayable(request.status);
          const created = await this.documents.create(tx, {
            ownerType: PAYOUT_OWNER_TYPE,
            ownerId: body.paymentRequestId,
            filename: body.filename,
            declaredMime: body.declaredMime,
            sizeBytes: body.sizeBytes,
          });
          return {
            status: 201,
            response: {
              documentId: created.documentId,
              versionId: created.versionId,
              uploadPath: `/v1/payouts/proof-files/${created.documentId}/versions/${created.versionId}/content`,
            },
          };
        },
      );
      return done.response;
    });
  }

  async receiveProofFile(
    documentId: string,
    versionId: string,
    src: Readable,
    contentLength: number,
  ): Promise<DocumentVersionDto> {
    const { scope, actor } = this.caller.current();
    const found = await withTx(
      this.db,
      scope,
      actor,
      async (tx) =>
        await tx
          .select({ id: documentVersions.id })
          .from(documentVersions)
          .innerJoin(
            documents,
            and(
              eq(documents.tenantId, documentVersions.tenantId),
              eq(documents.organizationId, documentVersions.organizationId),
              eq(documents.id, documentVersions.documentId),
            ),
          )
          .where(
            and(
              scoped(scope).where(documents, eq(documents.id, documentId)),
              eq(documents.ownerType, PAYOUT_OWNER_TYPE),
              isNull(documents.removedAt),
              eq(documentVersions.id, versionId),
            ),
          )
          .limit(1),
      READ_ONLY,
    );
    if (found.length === 0) throw notFound('Document not found');
    // Checked after the lookup, so an id of another tenant or entity is 404 whatever the request carries. A body
    // parser already consumed the stream when the client sent the file as application/json or a form.
    if (src.readableEnded) {
      throw new UnsupportedMediaTypeException(
        'Send the file with its own Content-Type (for example application/pdf), not as JSON or a form',
      );
    }
    return this.documents.receiveContent(versionId, src, contentLength, {
      documentId,
      who: { scope, actor },
    });
  }

  // ------------------------------------------------------------------------------------------- record

  async record(body: RecordPayoutBody, idempotencyKey: string): Promise<PayoutDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command: 'payables.payout.record', key: idempotencyKey, body },
        async () => {
          const payout = await this.recordInTx(tx, scope, actor, body);
          return { status: 201, response: await this.detailFor(tx, scope, principal, payout.id) };
        },
      );
      return done.response;
    });
  }

  private async recordInTx(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    body: RecordPayoutBody,
  ): Promise<PayoutRow> {
    const recorder = userOf(actor);
    const request = await this.lockRequest(tx, scope, body.paymentRequestId);
    const checked = await this.checkAgainstRequest(tx, scope, request, body, null);
    const [payout] = await tx
      .insert(payouts)
      .values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        payeeKind: 'vendor',
        vendorId: request.vendorId,
        paymentRequestId: request.id,
        method: body.method,
        fromBankAccountId: checked.bankAccountId,
        fromCashAccountId: checked.cashAccountId,
        payeeBankLast4: request.bankLast4,
        currency: request.currency,
        amount: checked.amount,
        paidOn: body.paidOn,
        bankReference: body.bankReference ?? null,
        status: 'recorded',
        recordedBy: recorder,
        ...checked.fx,
      })
      .returning();
    if (payout === undefined) throw new Error('payout insert returned no row');
    await this.insertLines(tx, scope, payout.id, checked.lines);
    if (body.chequeNo !== undefined) {
      const [vendor] = await tx
        .select({ legalName: vendors.legalName })
        .from(vendors)
        .where(and(eq(vendors.tenantId, scope.tenantId), eq(vendors.id, request.vendorId)));
      let cheque: typeof cheques.$inferSelect;
      try {
        const [insertedCheque] = await tx
          .insert(cheques)
          .values({
            ...scope,
            direction: 'issued',
            bankAccountId: checked.bankAccountId!,
            chequeNo: body.chequeNo,
            chequeDate: body.chequeDate!,
            amount: checked.amount,
            currency: request.currency,
            partyName: vendor?.legalName ?? 'Vendor',
            payoutId: payout.id,
            status: 'open',
          })
          .returning();
        if (!insertedCheque) throw new Error('cheque insert returned no row');
        cheque = insertedCheque;
      } catch (error) {
        const pg = error as {
          cause?: { code?: string; constraint?: string };
          code?: string;
          constraint?: string;
        };
        if (
          (pg.cause?.code ?? pg.code) === '23505' &&
          (pg.cause?.constraint ?? pg.constraint) ===
            'cheques_tenant_org_account_direction_no_unique'
        ) {
          throw new ConflictException({
            code: 'CHEQUE_NUMBER_TAKEN',
            message: 'This cheque number is already registered',
          });
        }
        throw error;
      }
      await tx
        .update(payouts)
        .set({ chequeId: cheque!.id, updatedAt: this.clock() })
        .where(scoped(scope).where(payouts, eq(payouts.id, payout.id)));
      await this.audit.record(tx, {
        action: 'bank.cheque.registered',
        entityType: 'cheques',
        entityId: cheque!.id,
        after: {
          status: 'open',
          direction: 'issued',
          chequeNo: cheque!.chequeNo,
          amount: cheque!.amount,
          payee_kind: payout.payeeKind,
          payroll_run_id: payout.payrollRunId,
        },
      });
    }
    if (body.proofDocumentIds !== undefined) {
      await this.linkProofs(tx, scope, actor, payout, body.proofDocumentIds);
    }
    await this.audit.record(tx, {
      action: 'payables.payout.recorded',
      entityType: PAYOUT_AUDIT_ENTITY,
      entityId: payout.id,
      after: {
        status: 'recorded',
        amount: payout.amount,
        currency: payout.currency,
        paymentRequestId: request.id,
        payee_kind: payout.payeeKind,
        payroll_run_id: payout.payrollRunId,
      },
    });
    await this.notify.notifyRole(tx, 'finance', {
      title: 'A payment is waiting for confirmation',
      body: `${await this.payeeName(tx, scope, payout)}: ${payout.currency} ${payout.amount}`,
      link: `/payables/payouts/${payout.id}`,
      dedupeKey: `payout:${payout.id}:recorded`,
    });
    return payout;
  }

  // ------------------------------------------------------------------------------------------- update

  async update(
    id: string,
    body: UpdatePayoutBody,
    idempotencyKey: string,
  ): Promise<PayoutDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    return this.command(
      scope,
      actor,
      'payables.payout.update',
      id,
      body,
      idempotencyKey,
      async (tx) => {
        const row = await this.lockPayout(tx, scope, id);
        await this.assertMaySee(tx, scope, principal, row);
        await this.assertNotInOpenBatch(tx, scope, row);
        if (row.status !== 'recorded') throw invalidTransition(row.status, 'changed');
        if (row.payeeKind !== 'vendor') {
          throw conflict(
            'invalid_transition',
            row.payeeKind === 'tax_authority'
              ? 'A tax payment cannot be changed; withdraw it and record it again'
              : 'An employee payment cannot be changed; withdraw it and record it again',
          );
        }
        if (userOf(actor) !== row.recordedBy) throw notRecorder();
        if (row.version !== body.expectedVersion) throw staleVersion();
        const next = body.payout;
        if (next.paymentRequestId.toLowerCase() !== row.paymentRequestId?.toLowerCase()) {
          throw new PayoutError('PAYOUT_LINES_INVALID', 'A payment stays on its payment request');
        }
        if (row.chequeId !== null && next.chequeNo !== undefined) {
          const [existingCheque] = await tx
            .select({ chequeNo: cheques.chequeNo })
            .from(cheques)
            .where(scoped(scope).where(cheques, eq(cheques.id, row.chequeId)));
          if (existingCheque?.chequeNo !== next.chequeNo) {
            throw new PayoutError(
              'PAYOUT_LINES_INVALID',
              'Cancel the cheque in the cheque register first',
            );
          }
        }
        const request = await this.lockRequest(tx, scope, next.paymentRequestId);
        const checked = await this.checkAgainstRequest(tx, scope, request, next, row.id);
        await tx
          .delete(payoutLines)
          .where(scoped(scope).where(payoutLines, eq(payoutLines.payoutId, row.id)));
        await this.insertLines(tx, scope, row.id, checked.lines);
        const updated = await updateVersioned(tx, payouts, row.id, body.expectedVersion, {
          method: next.method,
          fromBankAccountId: checked.bankAccountId,
          fromCashAccountId: checked.cashAccountId,
          amount: checked.amount,
          paidOn: next.paidOn,
          bankReference: next.bankReference ?? null,
          ...checked.fx,
          updatedAt: this.clock(),
        });
        if (next.proofDocumentIds !== undefined) {
          const linked = new Set(await this.proofIds(tx, scope, row.id));
          const fresh = next.proofDocumentIds.filter((d) => !linked.has(d.toLowerCase()));
          await this.linkProofs(tx, scope, actor, updated, fresh);
        }
        await this.audit.record(tx, {
          action: 'payables.payout.updated',
          entityType: PAYOUT_AUDIT_ENTITY,
          entityId: row.id,
          before: {
            status: row.status,
            amount: row.amount,
            paidOn: row.paidOn,
            bankReference: row.bankReference,
          },
          after: {
            status: updated.status,
            amount: updated.amount,
            paidOn: updated.paidOn,
            bankReference: updated.bankReference,
            payee_kind: row.payeeKind,
            payroll_run_id: row.payrollRunId,
          },
        });
        return this.detailFor(tx, scope, principal, row.id);
      },
    );
  }

  // ------------------------------------------------------------------------------------------ confirm

  async confirmCommand(
    id: string,
    body: ConfirmPayoutBody,
    idempotencyKey: string,
  ): Promise<PayoutDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    return this.command(
      scope,
      actor,
      'payables.payout.confirm',
      id,
      body,
      idempotencyKey,
      async (tx) => {
        const existing = await this.lockPayout(tx, scope, id);
        await this.assertMaySee(tx, scope, principal, existing);
        await this.assertNotInOpenBatch(tx, scope, existing);
        const row = await this.confirm(tx, scope, actor, id, body);
        return this.detailFor(tx, scope, principal, row.id);
      },
    );
  }

  async confirm(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payoutId: string,
    input: { expectedVersion: number; soleEligibleReason?: string | undefined },
  ): Promise<PayoutRow> {
    const row = await this.lockPayout(tx, scope, payoutId);
    // The self check is below, not in sodUserIds: the sole eligible Founder must be able to pass it.
    this.authz.assert('payables.payout.confirm', {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      sodUserIds: [],
    });
    if (row.status !== 'recorded') throw invalidTransition(row.status, 'confirmed');
    if (row.version !== input.expectedVersion) throw staleVersion();

    const confirmer = userOf(actor);
    let soleReason: string | null = null;
    if (confirmer === row.recordedBy) {
      const { principal } = this.caller.current();
      const sole = await this.soleEligibleToConfirm(tx, scope, principal);
      if (!sole) throw selfVerification();
      const reason = input.soleEligibleReason?.trim() ?? '';
      if (reason === '') {
        throw new PayoutError(
          'sole_eligible_reason_required',
          'Nobody else may confirm this payment; give a reason to confirm it yourself',
        );
      }
      soleReason = reason;
    }

    // The request lock comes before the proof check: removing a proof holds a share lock on the request, so a removal
    // that is still open is waited for here and then seen by the check.
    if (row.paymentRequestId !== null) {
      const request = await this.lockRequest(tx, scope, row.paymentRequestId);
      if (!isPayable(request.status)) throw notPayable(request.status);
    }

    const proofs = await this.proofIds(tx, scope, row.id);
    if (proofs.length === 0 || !(await this.allClean(tx, scope, proofs))) {
      throw new PayoutError(
        'PAYOUT_PROOF_REQUIRED',
        'Add a proof file that has passed the virus scan before confirming',
      );
    }
    const lines = await this.linesOf(tx, scope, row.id);

    const paidAt = new Date(`${row.paidOn}T00:00:00+05:45`);
    let fx: { fxRate: string; fxSource: string | null; fxDate: string | null; amountNpr: string };
    if (row.fxRate !== null) {
      fx = {
        fxRate: row.fxRate,
        fxSource: row.fxSource,
        fxDate: row.fxDate,
        amountNpr: roundMoney(parseDecimal(row.amount).times(parseDecimal(row.fxRate))).toFixed(2),
      };
    } else {
      const snap = await this.money.toNprSnapshot(
        tx,
        scope,
        { currency: row.currency, amount: row.amount },
        paidAt,
      );
      fx = {
        fxRate: snap.rate,
        fxSource: snap.rateSource,
        fxDate: snap.rateDate,
        amountNpr: snap.amountNpr,
      };
    }
    // A rate from settings is checked only here, and an older recorded rate may predate the record-time check.
    if (!parseDecimal(fx.amountNpr).gt(0)) {
      throw new PayoutError(
        'PAYOUT_LINES_INVALID',
        'At this exchange rate the payment is worth less than NPR 0.01',
      );
    }
    const withSnapshot: PayoutRow = { ...row, ...fx };

    await this.handlerFor(row.payeeKind).onConfirmed(tx, scope, actor, withSnapshot, lines);

    // The last row lock of the command.
    const issued = await this.numbering.issue(tx, PAYOUT_SERIES, paidAt);
    const now = this.clock();
    const updated = await updateVersioned(tx, payouts, row.id, input.expectedVersion, {
      status: 'confirmed',
      confirmedBy: confirmer,
      confirmedAt: now,
      soleEligibleReason: soleReason,
      ...fx,
      number: issued.number,
      seq: issued.seq,
      fiscalYear: issued.fiscalYear,
      updatedAt: now,
    });
    await this.audit.record(tx, {
      action: 'payables.payout.confirmed',
      entityType: PAYOUT_AUDIT_ENTITY,
      entityId: row.id,
      before: { status: row.status },
      after: {
        status: 'confirmed',
        number: issued.number,
        amountNpr: fx.amountNpr,
        payee_kind: row.payeeKind,
        payroll_run_id: row.payrollRunId,
      },
      ...(soleReason !== null ? { meta: { soleEligibleReason: soleReason } } : {}),
    });
    await this.events.publish(tx, {
      type: 'payout.confirmed',
      entityId: row.id,
      payload: {
        payoutId: row.id,
        payeeKind: row.payeeKind,
        number: issued.number,
        paidOn: row.paidOn,
      },
    });
    await this.notify.notifyUser(tx, {
      userId: row.recordedBy,
      title: `Payment ${issued.number} confirmed`,
      body:
        row.payeeKind === 'vendor'
          ? await this.payeeName(tx, scope, row)
          : row.payeeKind === 'tax_authority'
            ? 'Tax payment'
            : 'Employee payment',
      link: `/payables/payouts/${row.id}`,
      dedupeKey: `payout:${row.id}:confirmed`,
    });
    return updated;
  }

  // ------------------------------------------------------------------------------ reject and withdraw

  async reject(
    id: string,
    body: RejectPayoutBody,
    idempotencyKey: string,
  ): Promise<PayoutDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    return this.command(
      scope,
      actor,
      'payables.payout.reject',
      id,
      body,
      idempotencyKey,
      async (tx) => {
        const row = await this.lockPayout(tx, scope, id);
        await this.assertMaySee(tx, scope, principal, row);
        await this.assertNotInOpenBatch(tx, scope, row);
        await this.rejectInTx(tx, scope, actor, id, body);
        return this.detailFor(tx, scope, principal, row.id);
      },
    );
  }

  async rejectInTx(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payoutId: string,
    input: { expectedVersion: number; reason: string },
  ): Promise<PayoutRow> {
    const row = await this.lockPayout(tx, scope, payoutId);
    if (row.status !== 'recorded') throw invalidTransition(row.status, 'rejected');
    if (row.version !== input.expectedVersion) throw staleVersion();
    const reason = input.reason.trim();
    const updated = await updateVersioned(tx, payouts, row.id, input.expectedVersion, {
      status: 'rejected',
      rejectionReason: reason,
      updatedAt: this.clock(),
    });
    const lines = await this.linesOf(tx, scope, row.id);
    await this.handlers.get(row.payeeKind)?.onReleased?.(tx, scope, actor, row, lines);
    await this.audit.record(tx, {
      action: 'payables.payout.rejected',
      entityType: PAYOUT_AUDIT_ENTITY,
      entityId: row.id,
      before: { status: row.status },
      after: {
        status: updated.status,
        rejectionReason: reason,
        payee_kind: row.payeeKind,
        payroll_run_id: row.payrollRunId,
      },
    });
    await this.notify.notifyUser(tx, {
      userId: row.recordedBy,
      title: 'Payment rejected',
      body: reason,
      link: `/payables/payouts/${row.id}`,
      dedupeKey: `payout:${row.id}:rejected`,
    });
    return updated;
  }

  async withdraw(
    id: string,
    body: WithdrawPayoutBody,
    idempotencyKey: string,
  ): Promise<PayoutDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    return this.command(
      scope,
      actor,
      'payables.payout.withdraw',
      id,
      body,
      idempotencyKey,
      async (tx) => {
        const row = await this.lockPayout(tx, scope, id);
        await this.assertMaySee(tx, scope, principal, row);
        await this.assertNotInOpenBatch(tx, scope, row);
        if (row.status !== 'recorded') throw invalidTransition(row.status, 'withdrawn');
        if (row.version !== body.expectedVersion) throw staleVersion();
        if (userOf(actor) !== row.recordedBy) throw notRecorder();
        const updated = await updateVersioned(tx, payouts, row.id, body.expectedVersion, {
          status: 'withdrawn',
          updatedAt: this.clock(),
        });
        const lines = await this.linesOf(tx, scope, row.id);
        await this.handlers.get(row.payeeKind)?.onReleased?.(tx, scope, actor, row, lines);
        await this.audit.record(tx, {
          action: 'payables.payout.withdrawn',
          entityType: PAYOUT_AUDIT_ENTITY,
          entityId: row.id,
          before: { status: row.status },
          after: {
            status: updated.status,
            payee_kind: row.payeeKind,
            payroll_run_id: row.payrollRunId,
          },
        });
        return this.detailFor(tx, scope, principal, row.id);
      },
    );
  }

  // ------------------------------------------------------------------------------------------ reverse

  async reverseCommand(
    id: string,
    body: ReversePayoutBody,
    idempotencyKey: string,
  ): Promise<PayoutDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    return this.command(
      scope,
      actor,
      'payables.payout.reverse',
      id,
      body,
      idempotencyKey,
      async (tx) => {
        const existing = await this.lockPayout(tx, scope, id);
        await this.assertMaySee(tx, scope, principal, existing);
        await this.assertNotInOpenBatch(tx, scope, existing);
        const row = await this.reverse(tx, scope, actor, id, body);
        return this.detailFor(tx, scope, principal, row.id);
      },
    );
  }

  async reverse(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payoutId: string,
    input: { expectedVersion: number; reason: string },
  ): Promise<PayoutRow> {
    const row = await this.lockPayout(tx, scope, payoutId);
    if (row.status !== 'confirmed') throw invalidTransition(row.status, 'reversed');
    if (row.version !== input.expectedVersion) throw staleVersion();
    const sourceType = PAYOUT_SOURCE_TYPES[row.payeeKind];
    if (
      sourceType !== undefined &&
      (await isSourceReconciled(tx, scope, { sourceType, sourceId: row.id }))
    ) {
      throw new PayoutError(
        'PAYOUT_IN_RECONCILIATION',
        'This payment is matched in a submitted or approved bank reconciliation; reopen the reconciliation first',
      );
    }
    const reason = input.reason.trim();
    const reverser = userOf(actor);
    if (row.paymentRequestId !== null) {
      await this.lockRequest(tx, scope, row.paymentRequestId);
    }
    const lines = await this.linesOf(tx, scope, row.id);
    await this.handlerFor(row.payeeKind).onReversed(tx, scope, actor, row, lines, reason);
    const now = this.clock();
    const updated = await updateVersioned(tx, payouts, row.id, input.expectedVersion, {
      status: 'reversed',
      reversalReason: reason,
      reversedBy: reverser,
      reversedAt: now,
      updatedAt: now,
    });
    await this.audit.record(tx, {
      action: 'payables.payout.reversed',
      entityType: PAYOUT_AUDIT_ENTITY,
      entityId: row.id,
      before: { status: row.status },
      after: {
        status: 'reversed',
        payee_kind: row.payeeKind,
        payroll_run_id: row.payrollRunId,
      },
      meta: { reason },
    });
    return updated;
  }

  // ---------------------------------------------------------------------------------------- add proof

  async addProof(
    id: string,
    body: AddPayoutProofBody,
    idempotencyKey: string,
  ): Promise<PayoutDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    return this.command(
      scope,
      actor,
      'payables.payout.proof_add',
      id,
      body,
      idempotencyKey,
      async (tx) => {
        const row = await this.lockPayout(tx, scope, id);
        await this.assertMaySee(tx, scope, principal, row);
        if (row.status !== 'recorded') {
          throw conflict(
            'invalid_transition',
            'Proof can be added only before the payment is confirmed',
          );
        }
        await this.linkProofs(tx, scope, actor, row, [body.documentId]);
        await this.audit.record(tx, {
          action: 'payables.payout.proof_added',
          entityType: PAYOUT_AUDIT_ENTITY,
          entityId: row.id,
          before: { status: row.status },
          after: {
            status: row.status,
            documentId: body.documentId,
            payee_kind: row.payeeKind,
            payroll_run_id: row.payrollRunId,
          },
        });
        return this.detailFor(tx, scope, principal, row.id);
      },
    );
  }

  /** Public so F16 and F32 link proofs inside their own commands (R-15). Record step 10. */
  async linkProofs(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    payout: PayoutRow,
    documentIds: readonly string[],
  ): Promise<void> {
    const createdBy = userOf(actor);
    const distinct = [...new Map(documentIds.map((d) => [d.toLowerCase(), d])).values()];
    // The reuse rule reads other payouts' links and then inserts one; serialize it per document (sorted, so two
    // commands linking the same documents never wait on each other in opposite orders).
    for (const id of distinct.map((d) => d.toLowerCase()).sort()) {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`payout_proof:${scope.tenantId}:${id}`}, 0))`,
      );
    }
    for (const documentId of distinct) {
      const [doc] = await tx
        .select({ id: documents.id, ownerType: documents.ownerType, ownerId: documents.ownerId })
        .from(documents)
        .where(
          and(
            scoped(scope).where(documents, eq(documents.id, documentId)),
            isNull(documents.removedAt),
          ),
        );
      if (doc === undefined) throw proofInvalid();
      const links = await tx
        .select({ payouts })
        .from(payoutProofs)
        .innerJoin(
          payouts,
          and(
            eq(payouts.tenantId, payoutProofs.tenantId),
            eq(payouts.organizationId, payoutProofs.organizationId),
            eq(payouts.id, payoutProofs.payoutId),
          ),
        )
        .where(scoped(scope).where(payoutProofs, eq(payoutProofs.documentId, doc.id)));
      const verdict = proofLinkVerdict({
        expected: this.ownerFor(payout),
        document: { ownerType: doc.ownerType, ownerId: doc.ownerId },
        alreadyLinkedHere: links.some((l) => l.payouts.id === payout.id),
        otherLinkedOwners: links
          .filter((l) => l.payouts.id !== payout.id)
          .map((l) => this.ownerFor(l.payouts)),
      });
      const [bad] = await tx
        .select({ id: documentVersions.id })
        .from(documentVersions)
        .where(
          and(
            scoped(scope).where(documentVersions, eq(documentVersions.documentId, doc.id)),
            inArray(documentVersions.status, ['infected', 'rejected']),
          ),
        )
        .limit(1);
      if (verdict === 'refuse' || bad !== undefined) throw proofInvalid();
      if (verdict === 'already_linked') continue;
      await tx.insert(payoutProofs).values({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        payoutId: payout.id,
        documentId: doc.id,
        createdBy,
      });
    }
  }

  // ------------------------------------------------------------------------------------------ helpers

  private ownerFor(payout: PayoutRow): PayoutProofOwner {
    return (
      this.handlers.get(payout.payeeKind)?.proofOwner?.(payout) ?? {
        ownerType: PAYOUT_OWNER_TYPE,
        ownerId: payout.paymentRequestId ?? '',
      }
    );
  }

  private handlerFor(kind: PayoutPayeeKind): PayoutPayeeHandler {
    const handler = this.handlers.get(kind);
    if (handler === undefined) throw new Error(`no payee handler for ${kind}`);
    return handler;
  }

  /** withTx -> withIdempotency for a command on an existing payout; the id is part of the hashed body. */
  private command<B extends object>(
    scope: TxScope,
    actor: Actor,
    command: string,
    id: string,
    body: B,
    idempotencyKey: string,
    run: (tx: DbTransaction) => Promise<PayoutDetailDto>,
  ): Promise<PayoutDetailDto> {
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key: idempotencyKey, body: { id, ...body } },
        async () => ({ status: 200, response: await run(tx) }),
      );
      return done.response;
    });
  }

  private async detailFor(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    id: string,
  ): Promise<PayoutDetailDto> {
    const detail = await this.read.detail(tx, scope, id);
    if (detail === undefined) throw new Error(`payout ${id} vanished inside its own command`);
    const shown = redactPayout(
      principal,
      detail,
      detail.lines.map((l) => l.sourceKind),
    );
    if (shown === null) throw notFound();
    return shown;
  }

  private async assertNotInOpenBatch(
    tx: DbTransaction,
    scope: TxScope,
    row: PayoutRow,
  ): Promise<void> {
    if (row.batchId === null) return;
    const [batch] = await tx
      .select({ status: payoutBatches.status, number: payoutBatches.number })
      .from(payoutBatches)
      .where(scoped(scope).where(payoutBatches, eq(payoutBatches.id, row.batchId)))
      .limit(1);
    if (batch !== undefined && (batch.status === 'draft' || batch.status === 'exported')) {
      throw conflict(
        'invalid_transition',
        `This payment is in batch ${batch.number}. Confirm or cancel the batch first.`,
      );
    }
  }

  private async assertMaySee(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal | undefined,
    row: PayoutRow,
  ): Promise<void> {
    const lineKinds = await tx
      .selectDistinct({ sourceKind: payoutLines.sourceKind })
      .from(payoutLines)
      .where(scoped(scope).where(payoutLines, eq(payoutLines.payoutId, row.id)));
    if (
      redactPayout(
        principal,
        row,
        lineKinds.map((line) => line.sourceKind),
      ) === null
    ) {
      throw notFound();
    }
  }

  private async lockPayout(tx: DbTransaction, scope: TxScope, id: string): Promise<PayoutRow> {
    const [row] = await tx
      .select()
      .from(payouts)
      .where(scoped(scope).where(payouts, eq(payouts.id, id)))
      .for('update');
    if (row === undefined) throw notFound();
    return row;
  }

  private async lockRequest(tx: DbTransaction, scope: TxScope, id: string): Promise<RequestRow> {
    const [request] = await tx
      .select()
      .from(paymentRequests)
      .where(scoped(scope).where(paymentRequests, eq(paymentRequests.id, id)))
      .for('update');
    if (request === undefined) throw notFound('Payment request not found');
    return request;
  }

  /** Record steps 2 to 7 against the locked request; `excludePayoutId` is the payout being updated. */
  private async checkAgainstRequest(
    tx: DbTransaction,
    scope: TxScope,
    request: RequestRow,
    body: RecordPayoutBody,
    excludePayoutId: string | null,
  ) {
    if (!isPayable(request.status)) throw notPayable(request.status);
    let bankAccountId: string | null;
    let cashAccountId: string | null;
    if (body.fromCashAccountId !== undefined) {
      if (body.fromBankAccountId !== undefined || body.method !== 'cash') {
        throw unprocessable('BANK_ACCOUNT_INVALID', 'A cash payment is paid from one cash account');
      }
      const [account] = await tx
        .select({ status: cashAccounts.status, currency: cashAccounts.currency })
        .from(cashAccounts)
        .where(scoped(scope).where(cashAccounts, eq(cashAccounts.id, body.fromCashAccountId)))
        .for('share');
      if (account === undefined || account.status === 'retired') {
        throw unprocessable(
          'BANK_ACCOUNT_INVALID',
          'Choose an active cash account of this company',
        );
      }
      if (account.currency !== request.currency) {
        throw new PayoutError(
          'PAYOUT_ACCOUNT_CURRENCY',
          `The paying account holds ${account.currency}, the request is in ${request.currency}`,
        );
      }
      bankAccountId = null;
      cashAccountId = body.fromCashAccountId;
    } else {
      bankAccountId = body.fromBankAccountId ?? request.fromBankAccountId;
      cashAccountId = null;
      await this.assertAccount(tx, scope, bankAccountId, request.currency);
    }
    if (body.chequeNo !== undefined || body.chequeDate !== undefined) {
      if (body.method !== 'cheque') {
        throw new PayoutError('PAYOUT_LINES_INVALID', 'Cheque details belong to a cheque payment');
      }
      if (body.chequeNo === undefined || body.chequeDate === undefined) {
        throw new PayoutError('PAYOUT_LINES_INVALID', 'Enter the cheque number and date');
      }
    }
    let lines: CheckedPayoutLine[];
    let amount: string;
    if (request.paymentType === 'advance') {
      const filters = [
        eq(payouts.paymentRequestId, request.id),
        inArray(payouts.status, [...LIVE_PAYOUT_STATUSES]),
        ...(excludePayoutId === null ? [] : [ne(payouts.id, excludePayoutId)]),
      ];
      const [taken] = await tx
        .select({
          amount: sql<string>`coalesce(sum(${payouts.amount}), 0)::numeric(18, 2)::text`,
        })
        .from(payouts)
        .where(scoped(scope).where(payouts, and(...filters)));
      const remaining = parseDecimal(request.totalAmount).minus(parseDecimal(taken?.amount ?? '0'));
      const left = moneyToString(remaining.gt(0) ? remaining : parseDecimal('0'));
      const checked = checkAdvancePayoutLines(body.lines, left);
      if (!checked.ok) {
        throw new PayoutError(
          checked.code,
          checked.code === 'PAYOUT_LINES_INVALID'
            ? 'An advance is paid with one advance line'
            : 'The payment is more than the advance has left',
        );
      }
      amount = checked.amount;
      lines = [
        {
          lineNo: 1,
          sourceKind: 'advance',
          paymentRequestLineId: null,
          openItemId: null,
          amount,
        },
      ];
    } else {
      const advanceLine = body.lines.findIndex((line) => line.sourceKind === 'advance');
      if (advanceLine >= 0) {
        throw new PayoutError(
          'PAYOUT_LINES_INVALID',
          `Line ${advanceLine + 1}: this request pays bill lines only`,
        );
      }
      const requestLines = await this.requestLinesLeft(tx, scope, request.id, excludePayoutId);
      const checked = checkPayoutLines(body.lines, requestLines);
      lines = checked.map((line) => ({
        lineNo: line.lineNo,
        sourceKind: 'payment_request_line',
        paymentRequestLineId: line.paymentRequestLineId,
        openItemId: line.openItemId,
        amount: line.amount,
      }));
      amount = payoutTotal(lines);
    }
    if (body.bankReference !== undefined) {
      await this.assertReferenceFree(
        tx,
        scope,
        bankAccountId,
        cashAccountId,
        body.bankReference,
        excludePayoutId,
      );
    }
    let fx: { fxRate: string | null; fxSource: string | null; fxDate: string | null } = {
      fxRate: null,
      fxSource: null,
      fxDate: null,
    };
    if (request.currency !== 'NPR' && body.fxRate !== undefined) {
      if (body.fxSource === undefined || body.fxDate === undefined) {
        throw new PayoutError(
          'PAYOUT_LINES_INVALID',
          'The exchange rate needs its source and date',
        );
      }
      if (!parseDecimal(body.fxRate).gt(0)) {
        throw new PayoutError('PAYOUT_LINES_INVALID', 'The exchange rate must be above zero');
      }
      // The ledger refuses an item worth 0.00 NPR, so a rate that rounds the payment to nothing is refused here.
      if (!roundMoney(parseDecimal(amount).times(parseDecimal(body.fxRate))).gt(0)) {
        throw new PayoutError(
          'PAYOUT_LINES_INVALID',
          'At this exchange rate the payment is worth less than NPR 0.01',
        );
      }
      fx = { fxRate: body.fxRate, fxSource: body.fxSource, fxDate: body.fxDate };
    }
    return { bankAccountId, cashAccountId, lines, amount, fx };
  }

  private async assertAccount(
    tx: DbTransaction,
    scope: TxScope,
    accountId: string,
    currency: string,
  ): Promise<void> {
    const [account] = await tx
      .select({ status: companyBankAccounts.status, currency: companyBankAccounts.currency })
      .from(companyBankAccounts)
      .where(scoped(scope).where(companyBankAccounts, eq(companyBankAccounts.id, accountId)))
      .for('share');
    if (account === undefined || account.status === 'retired') {
      throw unprocessable(
        'BANK_ACCOUNT_INVALID',
        'This bank account is not an active account of your company',
      );
    }
    if (account.currency !== currency) {
      throw new PayoutError(
        'PAYOUT_ACCOUNT_CURRENCY',
        `The paying account holds ${account.currency}, the request is in ${currency}`,
      );
    }
  }

  /** Money rule 7: a live payout from the same account with the same reference key clashes. */
  async assertReferenceFree(
    tx: DbTransaction,
    scope: TxScope,
    bankAccountId: string | null,
    cashAccountId: string | null,
    reference: string,
    excludePayoutId: string | null,
    excludeBatchId: string | null = null,
  ): Promise<void> {
    const key = bankReferenceKey(reference);
    if (key === '') return;
    const accountId = bankAccountId ?? cashAccountId;
    if (accountId === null) throw new Error('A payout reference needs a paying account');
    const accountKey = `${bankAccountId === null ? 'cash' : 'bank'}:${accountId.toLowerCase()}`;
    // Two records on different requests lock different request rows and only share the account, so the check and
    // the insert are serialized per (account, reference key) for the rest of the transaction. The lock key comes from
    // the same SQL expression as the clash test, so two references the database calls equal always share one lock.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`payout_ref:${scope.tenantId}:${accountKey}:`} || ${referenceKeySql(sql`${reference}::text`)}, 0))`,
    );
    const [clash] = await tx
      .select({ id: payouts.id })
      .from(payouts)
      .where(
        and(
          scoped(scope).where(
            payouts,
            bankAccountId === null
              ? eq(payouts.fromCashAccountId, cashAccountId!)
              : eq(payouts.fromBankAccountId, bankAccountId),
          ),
          inArray(payouts.status, [...LIVE_PAYOUT_STATUSES]),
          sql`${payouts.bankReference} IS NOT NULL`,
          sql`${referenceKeySql(sql`${payouts.bankReference}`)} = ${referenceKeySql(sql`${reference}::text`)}`,
          excludePayoutId === null ? undefined : ne(payouts.id, excludePayoutId),
          excludeBatchId === null
            ? undefined
            : or(isNull(payouts.batchId), ne(payouts.batchId, excludeBatchId)),
        ),
      )
      .limit(1);
    if (clash !== undefined) {
      throw new PayoutError(
        'DUPLICATE_BANK_REFERENCE',
        'Another payment from this account already has this bank reference',
        { payoutId: clash.id },
      );
    }
  }

  /** The request's lines, each with what the other live payouts already take from it. */
  private async requestLinesLeft(
    tx: DbTransaction,
    scope: TxScope,
    requestId: string,
    excludePayoutId: string | null,
  ): Promise<RequestLineLeft[]> {
    const taken = sql<string>`coalesce((
      SELECT sum(pl.amount) FROM app.payout_lines pl
      JOIN app.payouts p ON p.tenant_id = pl.tenant_id AND p.organization_id = pl.organization_id
        AND p.id = pl.payout_id
      WHERE pl.tenant_id = app.payment_request_lines.tenant_id
        AND pl.organization_id = app.payment_request_lines.organization_id
        AND pl.payment_request_line_id = app.payment_request_lines.id
        AND p.status IN ('recorded', 'confirmed')
        ${excludePayoutId === null ? sql`` : sql`AND p.id <> ${excludePayoutId}`}
    ), 0)::text`;
    return tx
      .select({
        id: paymentRequestLines.id,
        lineNo: paymentRequestLines.lineNo,
        openItemId: paymentRequestLines.openItemId,
        amount: paymentRequestLines.amount,
        taken,
      })
      .from(paymentRequestLines)
      .where(
        scoped(scope).where(
          paymentRequestLines,
          eq(paymentRequestLines.paymentRequestId, requestId),
        ),
      )
      .orderBy(asc(paymentRequestLines.lineNo));
  }

  private async insertLines(
    tx: DbTransaction,
    scope: TxScope,
    payoutId: string,
    lines: readonly CheckedPayoutLine[],
  ): Promise<void> {
    await tx.insert(payoutLines).values(
      lines.map((l) => ({
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        payoutId,
        lineNo: l.lineNo,
        sourceKind: l.sourceKind,
        paymentRequestLineId: l.paymentRequestLineId,
        openItemId: l.openItemId,
        amount: l.amount,
      })),
    );
  }

  private linesOf(tx: DbTransaction, scope: TxScope, payoutId: string): Promise<PayoutLineRow[]> {
    return tx
      .select()
      .from(payoutLines)
      .where(scoped(scope).where(payoutLines, eq(payoutLines.payoutId, payoutId)))
      .orderBy(asc(payoutLines.lineNo));
  }

  private async proofIds(tx: DbTransaction, scope: TxScope, payoutId: string): Promise<string[]> {
    const rows = await tx
      .select({ id: payoutProofs.documentId })
      .from(payoutProofs)
      .where(scoped(scope).where(payoutProofs, eq(payoutProofs.payoutId, payoutId)));
    return rows.map((r) => r.id);
  }

  /** For each document, the newest version that was not rejected must be clean (payments' allClean). */
  private async allClean(
    tx: DbTransaction,
    scope: TxScope,
    documentIds: readonly string[],
  ): Promise<boolean> {
    // A removed document proves nothing, whatever its versions say.
    const live = await tx
      .select({ id: documents.id })
      .from(documents)
      .where(
        and(
          scoped(scope).where(documents, inArray(documents.id, [...documentIds])),
          isNull(documents.removedAt),
        ),
      );
    if (live.length !== new Set(documentIds).size) return false;
    const versions = await tx
      .select({
        documentId: documentVersions.documentId,
        version: documentVersions.version,
        status: documentVersions.status,
      })
      .from(documentVersions)
      .where(
        scoped(scope).where(
          documentVersions,
          inArray(documentVersions.documentId, [...documentIds]),
        ),
      );
    const latest = new Map<string, { version: number; status: string }>();
    for (const v of versions) {
      if (v.status === 'rejected') continue;
      const seen = latest.get(v.documentId);
      if (seen === undefined || v.version > seen.version) latest.set(v.documentId, v);
    }
    return documentIds.every((id) => latest.get(id)?.status === 'clean');
  }

  private async payeeName(tx: DbTransaction, scope: TxScope, payout: PayoutRow): Promise<string> {
    if (payout.vendorId === null) return 'Payee';
    const [vendor] = await tx
      .select({ name: vendors.legalName })
      .from(vendors)
      .where(and(eq(vendors.tenantId, scope.tenantId), eq(vendors.id, payout.vendorId)));
    return vendor?.name ?? 'Vendor';
  }

  /**
   * The small-team rule for a recorder who confirms: true when they are a Founder (read live) and no other present
   * member of the entity holds `payables.payout.confirm` (a copy of sales-orders' soleEligibleToRelease).
   */
  private async soleEligibleToConfirm(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
  ): Promise<boolean> {
    if (!principal.roles.includes('founder')) return false;
    const now = await liveGrantsOf(
      tx,
      { users: new SqlUsersStore(this.db), grants: this.roleCache },
      scope,
      principal.userId,
    );
    if (now.status !== 'active' || !now.roles.includes('founder')) return false;
    const others = await otherEligibleUsers(
      tx,
      { grants: this.roleCache.tableOn(tx) },
      scope,
      'payables.payout.confirm',
      { excludeUserIds: [principal.userId], entityScoped: true },
    );
    return isSoleEligible(principal.roles, others);
  }
}

export function assertMayRead(principal: Principal): void {
  if (
    !can(principal, 'payables.payout.record').allowed &&
    !can(principal, 'payables.payout.confirm').allowed
  ) {
    throw new ForbiddenException({
      code: 'forbidden',
      message: 'Your roles do not include payments made',
    });
  }
}

function isPayable(status: string): boolean {
  return (PAYABLE_REQUEST_STATUSES as readonly string[]).includes(status);
}

function notPayable(status: string): PayoutError {
  return new PayoutError(
    'PAYMENT_REQUEST_NOT_PAYABLE',
    `This payment request cannot be paid now (status ${status})`,
  );
}

export function userOf(actor: Actor): string {
  if (actor.kind !== 'user') {
    throw new ForbiddenException({ code: 'forbidden', reason: 'no_permission' });
  }
  return actor.id;
}
