import type {
  CancelPayoutBatchBody,
  ConfirmPayoutBatchBody,
  CreatePayoutBatchBody,
  ExportPayoutBatchBody,
  PayoutBatchDetailDto,
  PayoutBatchDto,
  PayoutBatchListQuery,
  PayoutDto,
  PayoutLineSourceKind,
} from '@bos/contracts';
import {
  companyBankAccounts,
  documents,
  documentVersions,
  openItems,
  paymentRequests,
  payoutBatches,
  payoutLines,
  payoutProofs,
  payouts,
  scoped,
  vendorBills,
  type PayoutBatchRow,
  type PayoutRow,
} from '@bos/db';
import { moneyToString, parseDecimal, roundMoney } from '@bos/money-rules';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import { liveGrantsOf } from '../../../platform/authz/live-grants';
import type { Principal } from '../../../platform/authz/principal';
import { RoleCache } from '../../../platform/authz/role-cache';
import { isSoleEligible, otherEligibleUsers } from '../../../platform/authz/sole-eligible';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { updateVersioned, withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, systemActor, withTx, type Actor, type TxScope } from '../../../platform/db/tx';
import { DocumentsService } from '../../../platform/documents/documents.service';
import { NotifyService } from '../../../platform/notify/notify.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { readSetting } from '../../../platform/settings/settings.service';
import { SqlUsersStore } from '../../../platform/users/users.store';
import { CompanyAccountsLookup } from '../../company-accounts/company-accounts.lookup';
import { LedgerService } from '../../ledger/ledger.service';
import { PayoutError } from '../payout.errors';
import { PayoutReadService } from '../payout-read.service';
import { redactPayout } from '../payout-redaction';
import { PayoutsCaller } from '../payouts.caller';
import { PayoutsService } from '../payouts.service';
import { buildBankFile } from './bank-file';
import { PAYOUT_BATCH_EXPORT_JOB, PAYOUT_BATCH_OWNER_TYPE } from './payout-batch-owner.policy';

export { PAYOUT_BATCH_EXPORT_JOB };

export const PAYOUT_BATCHES_CLOCK = Symbol('PAYOUT_BATCHES_CLOCK');
export const PAYOUT_BATCH_AUDIT_ENTITY = 'payout_batches';
export const PAYOUT_BATCH_SERIES = 'PB';

export const PAYOUT_BATCH_ERROR_CODES = {
  BATCH_PAYOUT_NOT_ELIGIBLE: HttpStatus.CONFLICT,
  BATCH_MIXED_CURRENCY: HttpStatus.CONFLICT,
  BATCH_PAYEE_BANK_MISSING: HttpStatus.CONFLICT,
  BATCH_NOT_EXPORTED: HttpStatus.CONFLICT,
  sole_eligible_reason_required: HttpStatus.UNPROCESSABLE_ENTITY,
} as const;
export type PayoutBatchErrorCode = keyof typeof PAYOUT_BATCH_ERROR_CODES;

export class PayoutBatchError extends HttpException {
  constructor(
    readonly code: PayoutBatchErrorCode,
    message: string,
    readonly details?: Record<string, string | number>,
  ) {
    super({ code, message, ...(details ? { details } : {}) }, PAYOUT_BATCH_ERROR_CODES[code]);
  }
}

const notFound = (message = 'Payment batch not found') =>
  new NotFoundException({ code: 'not_found', message });
const conflict = (code: string, message: string) => new ConflictException({ code, message });
const staleVersion = () =>
  conflict('conflict', 'This payment batch was changed by someone else; reload it and try again');
const invalidTransition = (status: string, verb: string) =>
  conflict('invalid_transition', `A ${status} batch cannot be ${verb}`);

const iso = (at: Date) => at.toISOString();
const isoOrNull = (at: Date | null) => (at === null ? null : at.toISOString());
const referenceKeySql = (value: SQL) =>
  sql`lower(btrim(regexp_replace(${value}, '[[:space:]]+', ' ', 'g')))`;
const normalizeRef = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();

@Injectable()
export class PayoutBatchesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly caller: PayoutsCaller,
    private readonly accounts: CompanyAccountsLookup,
    private readonly documents: DocumentsService,
    private readonly ledger: LedgerService,
    private readonly notify: NotifyService,
    private readonly numbering: NumberingService,
    private readonly payouts: PayoutsService,
    private readonly payoutRead: PayoutReadService,
    @Optional() private readonly roleCache: RoleCache = new RoleCache(db),
    @Optional() @Inject(PAYOUT_BATCHES_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  async list(query: PayoutBatchListQuery): Promise<{ rows: PayoutBatchDto[]; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    assertMayRead(principal);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const where = scoped(scope).where(
          payoutBatches,
          and(
            query.status !== undefined ? eq(payoutBatches.status, query.status) : undefined,
            query.fromBankAccountId !== undefined
              ? eq(payoutBatches.fromBankAccountId, query.fromBankAccountId)
              : undefined,
          ),
        );
        const [{ total } = { total: 0 }] = await tx
          .select({ total: count() })
          .from(payoutBatches)
          .where(where);
        const rows = await tx
          .select()
          .from(payoutBatches)
          .where(where)
          .orderBy(desc(payoutBatches.createdAt), desc(payoutBatches.id))
          .limit(query.limit)
          .offset(query.offset);
        return { rows: await this.toDtos(tx, scope, principal, rows), total };
      },
      READ_ONLY,
    );
  }

  async get(id: string): Promise<PayoutBatchDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    assertMayRead(principal);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [row] = await tx
          .select()
          .from(payoutBatches)
          .where(scoped(scope).where(payoutBatches, eq(payoutBatches.id, id)));
        if (row === undefined) throw notFound();
        assertSalaryAccess(principal, row);
        return this.detailOf(tx, scope, principal, row);
      },
      READ_ONLY,
    );
  }

  async create(body: CreatePayoutBatchBody, idempotencyKey: string): Promise<PayoutBatchDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    userOf(actor);
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command: 'payables.payout_batch.create', key: idempotencyKey, body },
        async () => {
          const created = await this.createBatch(tx, scope, actor, {
            fromBankAccountId: body.fromBankAccountId,
            payoutIds: body.payoutIds,
            containsSalary: false,
          });
          const [row] = await tx
            .select()
            .from(payoutBatches)
            .where(scoped(scope).where(payoutBatches, eq(payoutBatches.id, created.id)));
          if (row === undefined) {
            throw new Error(`payout batch ${created.id} vanished inside its own create`);
          }
          return { status: 201, response: await this.detailOf(tx, scope, principal, row) };
        },
      );
      return done.response;
    });
  }

  async createBatch(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    input: { fromBankAccountId: string; payoutIds: string[]; containsSalary: boolean },
  ): Promise<{ id: string; number: string }> {
    if (actor.kind !== 'user') {
      throw new Error('createBatch needs a user actor');
    }
    const ids = input.payoutIds;
    const seen = new Set<string>();
    const repeated = new Set<string>();
    for (const id of ids) {
      const key = id.toLowerCase();
      if (seen.has(key)) repeated.add(key);
      else seen.add(key);
    }

    const distinctIds = [...new Set(ids)];
    const rows =
      distinctIds.length === 0
        ? []
        : await tx
            .select()
            .from(payouts)
            .where(scoped(scope).where(payouts, inArray(payouts.id, distinctIds)))
            .orderBy(asc(payouts.id))
            .for('update');
    const byId = new Map(rows.map((r) => [r.id.toLowerCase(), r]));

    const step3Refused = new Set<string>();
    for (const id of ids) {
      const key = id.toLowerCase();
      const row = byId.get(key);
      if (
        repeated.has(key) ||
        row === undefined ||
        row.status !== 'recorded' ||
        row.method !== 'bank_transfer' ||
        row.batchId !== null
      ) {
        step3Refused.add(key);
      }
    }

    const currencies = new Set(rows.map((r) => r.currency));
    if (step3Refused.size === 0 && currencies.size > 1) {
      throw new PayoutBatchError(
        'BATCH_MIXED_CURRENCY',
        'All payments of a batch must be in one currency',
      );
    }

    const refusedKeys = new Set(step3Refused);
    if (currencies.size <= 1) {
      for (const id of ids) {
        const key = id.toLowerCase();
        const row = byId.get(key);
        if (row !== undefined && row.fromBankAccountId !== input.fromBankAccountId) {
          refusedKeys.add(key);
        }
      }
    }

    if (refusedKeys.size > 0) {
      const refused: string[] = [];
      const emitted = new Set<string>();
      for (const id of ids) {
        const key = id.toLowerCase();
        if (refusedKeys.has(key) && !emitted.has(key)) {
          emitted.add(key);
          refused.push(id);
        }
      }
      throw new PayoutBatchError(
        'BATCH_PAYOUT_NOT_ELIGIBLE',
        'Some payments cannot go into a batch',
        { payoutIds: refused.join(',') },
      );
    }

    const currency = rows[0]!.currency;
    await this.accounts.assertBankAccountUsable(tx, scope, input.fromBankAccountId, currency);

    const total = sumAmounts(rows);
    const now = this.clock();
    const issued = await this.numbering.issue(tx, PAYOUT_BATCH_SERIES, now);
    const [batch] = await tx
      .insert(payoutBatches)
      .values(
        scoped(scope).values({
          number: issued.number,
          seq: issued.seq,
          fiscalYear: issued.fiscalYear,
          fromBankAccountId: input.fromBankAccountId,
          currency,
          status: 'draft',
          containsSalary: input.containsSalary,
          totalAmount: total,
          createdBy: actor.id,
          createdAt: now,
          updatedAt: now,
        }),
      )
      .returning();
    if (batch === undefined) throw new Error('payout batch insert returned no row');

    for (const row of rows) {
      await updateVersioned(tx, payouts, row.id, row.version, {
        batchId: batch.id,
        updatedAt: now,
      });
    }

    await this.audit.record(tx, {
      action: 'payables.payout_batch.created',
      entityType: PAYOUT_BATCH_AUDIT_ENTITY,
      entityId: batch.id,
      after: {
        status: 'draft',
        number: issued.number,
        totalAmount: total,
        payoutCount: rows.length,
        containsSalary: input.containsSalary,
      },
    });

    return { id: batch.id, number: issued.number };
  }

  async export(
    id: string,
    body: ExportPayoutBatchBody,
    idempotencyKey: string,
  ): Promise<PayoutBatchDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    const exporter = userOf(actor);

    const prep = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [row] = await tx
          .select()
          .from(payoutBatches)
          .where(scoped(scope).where(payoutBatches, eq(payoutBatches.id, id)));
        if (row === undefined) throw notFound();
        assertSalaryAccess(principal, row);
        if (row.status !== 'draft' && row.status !== 'exported') {
          throw invalidTransition(row.status, 'exported');
        }
        if (row.version !== body.expectedVersion) {
          return { stale: true as const };
        }
        const rows = fileOrder(await this.batchPayouts(tx, scope, id, false));
        const missing = rows.filter((r) => r.payeeBankLast4 === null).map((r) => r.id);
        if (missing.length > 0) {
          throw new PayoutBatchError(
            'BATCH_PAYEE_BANK_MISSING',
            'Some payees have no bank account',
            { payoutIds: missing.join(',') },
          );
        }
        const dtos = await this.payoutRead.toDto(tx, scope, rows);
        if (dtos.some((d) => redactPayout(principal, d, []) === null)) {
          throw new ForbiddenException({
            code: 'forbidden',
            message: 'Your roles do not include payments made',
          });
        }
        const formatSetting = await readSetting(tx, scope, 'payables.bank_file_format_confirmed');
        const formatConfirmed = formatSetting.value === true;
        const file = buildBankFile({
          batchNumber: row.number,
          exportCount: row.exportCount + 1,
          formatConfirmed,
          lines: dtos.map((d) => ({
            payoutId: d.id,
            payeeName: d.payeeName ?? '',
            payeeBankLast4: d.payeeBankLast4 as string,
            amount: d.amount,
            currency: d.currency,
            paidOn: d.paidOn,
            reference: d.paymentRequestNumber,
          })),
        });
        return {
          stale: false as const,
          file,
          total: sumAmounts(rows),
          formatConfirmed,
        };
      },
      READ_ONLY,
    );

    if (prep.stale) {
      const done = await withTx(this.db, scope, actor, (tx) =>
        withIdempotency<PayoutBatchDetailDto>(
          tx,
          { command: 'payables.payout_batch.export', key: idempotencyKey, body: { id, ...body } },
          () => {
            throw staleVersion();
          },
        ),
      );
      return done.response;
    }

    const sysActor = systemActor(PAYOUT_BATCH_EXPORT_JOB, actor.correlationId);
    const created = await withTx(this.db, scope, sysActor, async (tx) => {
      const locked = await this.lockBatch(tx, scope, id);
      if (locked.version !== body.expectedVersion) throw staleVersion();
      if (locked.status !== 'draft' && locked.status !== 'exported') {
        throw invalidTransition(locked.status, 'exported');
      }
      return this.documents.createGenerated(
        tx,
        { ownerType: PAYOUT_BATCH_OWNER_TYPE, ownerId: id },
        prep.file,
      );
    });

    await this.documents.receiveGenerated(created, prep.file, { scope, actor: sysActor });

    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command: 'payables.payout_batch.export', key: idempotencyKey, body: { id, ...body } },
        async () => {
          const locked = await this.lockBatch(tx, scope, id);
          if (locked.version !== body.expectedVersion) throw staleVersion();
          if (locked.status !== 'draft' && locked.status !== 'exported') {
            throw invalidTransition(locked.status, 'exported');
          }
          const now = this.clock();
          const nextExportCount = locked.exportCount + 1;
          const updated = await updateVersioned(tx, payoutBatches, id, body.expectedVersion, {
            status: 'exported',
            exportDocumentId: created.documentId,
            exportedAt: now,
            exportedBy: exporter,
            exportCount: nextExportCount,
            totalAmount: prep.total,
            updatedAt: now,
          });
          await this.audit.record(tx, {
            action: 'payables.payout_batch.exported',
            entityType: PAYOUT_BATCH_AUDIT_ENTITY,
            entityId: id,
            before: { status: locked.status, exportCount: locked.exportCount },
            after: {
              status: 'exported',
              exportCount: nextExportCount,
              exportDocumentId: created.documentId,
              totalAmount: prep.total,
            },
            meta: { formatConfirmed: prep.formatConfirmed },
          });
          await this.notify.notifyRole(tx, 'finance', {
            title: 'A payment batch is waiting for confirmation',
            body: `${updated.number}: ${updated.currency} ${prep.total}`,
            link: `/payables/batches/${id}`,
            dedupeKey: `payout_batch:${id}:exported:${nextExportCount}`,
          });
          return { status: 200, response: await this.detailOf(tx, scope, principal, updated) };
        },
      );
      return done.response;
    });
  }

  async confirm(
    id: string,
    body: ConfirmPayoutBatchBody,
    idempotencyKey: string,
  ): Promise<PayoutBatchDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    const confirmer = userOf(actor);
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command: 'payables.payout_batch.confirm', key: idempotencyKey, body: { id, ...body } },
        async () => {
          const batch = await this.lockBatch(tx, scope, id);
          assertSalaryAccess(principal, batch);
          if (batch.status === 'draft') {
            throw new PayoutBatchError(
              'BATCH_NOT_EXPORTED',
              'Export the bank file of this batch first',
            );
          }
          if (batch.status !== 'exported') throw invalidTransition(batch.status, 'confirmed');
          if (batch.version !== body.expectedVersion) throw staleVersion();

          let soleReason: string | null = null;
          if (confirmer === batch.createdBy || confirmer === batch.exportedBy) {
            const sole = await this.soleEligibleToConfirm(tx, scope, principal, batch);
            if (!sole) {
              throw new ForbiddenException({
                code: 'self_verification',
                reason: 'separation_of_duties',
                message: 'The person who created or exported a batch cannot confirm it',
              });
            }
            const trimmed = body.soleEligibleReason?.trim() ?? '';
            if (trimmed === '') {
              throw new PayoutBatchError(
                'sole_eligible_reason_required',
                'Nobody else may confirm this batch; give a reason to confirm it yourself',
              );
            }
            soleReason = trimmed;
          }

          const allBatchRows = await this.batchPayouts(tx, scope, id, true);
          const live = allBatchRows.filter((p) => p.status === 'recorded');
          const liveById = new Map(live.map((p) => [p.id.toLowerCase(), p]));
          const seenResults = new Set<string>();
          const badIds = new Set<string>();
          for (const r of body.results) {
            const k = r.payoutId.toLowerCase();
            if (!liveById.has(k) || seenResults.has(k)) badIds.add(r.payoutId);
            else seenResults.add(k);
          }
          for (const p of live) {
            if (!seenResults.has(p.id.toLowerCase())) badIds.add(p.id);
          }
          if (badIds.size > 0) {
            throw new PayoutBatchError(
              'BATCH_PAYOUT_NOT_ELIGIBLE',
              'Some payments cannot go into a batch',
              { payoutIds: [...badIds].join(',') },
            );
          }

          const paidItems: { payout: PayoutRow; reference: string }[] = [];
          const failedItems: { payout: PayoutRow; failureReason: string }[] = [];
          for (const r of body.results) {
            const payout = liveById.get(r.payoutId.toLowerCase())!;
            if (r.outcome === 'paid') {
              const ref = r.bankReference?.trim() || payout.bankReference;
              if (!ref) {
                throw new BadRequestException({
                  code: 'bad_request',
                  message: 'Give the bank reference of every paid payment',
                });
              }
              paidItems.push({ payout, reference: ref });
            } else {
              failedItems.push({ payout, failureReason: r.failureReason! });
            }
          }
          if (paidItems.length === 0) {
            throw new BadRequestException({
              code: 'bad_request',
              message: 'Mark at least one payment as paid, or cancel the batch',
            });
          }

          const seenRefs = new Set<string>();
          for (const item of paidItems) {
            const key = normalizeRef(item.reference);
            if (seenRefs.has(key)) {
              throw new PayoutError(
                'DUPLICATE_BANK_REFERENCE',
                'Another payment from this account already has this bank reference',
                { payoutId: item.payout.id },
              );
            }
            seenRefs.add(key);
          }
          for (const item of [...paidItems].sort((a, b) =>
            normalizeRef(a.reference).localeCompare(normalizeRef(b.reference)),
          )) {
            await tx.execute(
              sql`SELECT pg_advisory_xact_lock(hashtextextended(${`payout_ref:${scope.tenantId}:bank:${batch.fromBankAccountId.toLowerCase()}:`} || ${referenceKeySql(sql`${item.reference}::text`)}, 0))`,
            );
            const [clash] = await tx
              .select({ id: payouts.id })
              .from(payouts)
              .where(
                and(
                  scoped(scope).where(
                    payouts,
                    eq(payouts.fromBankAccountId, batch.fromBankAccountId),
                  ),
                  inArray(payouts.status, ['recorded', 'confirmed']),
                  sql`${payouts.bankReference} IS NOT NULL`,
                  sql`${referenceKeySql(sql`${payouts.bankReference}`)} = ${referenceKeySql(sql`${item.reference}::text`)}`,
                  or(isNull(payouts.batchId), ne(payouts.batchId, id)),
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

          const paidIds = paidItems.map((i) => i.payout.id);
          const requestIds = [
            ...new Set(
              paidItems
                .map((i) => i.payout.paymentRequestId)
                .filter((v): v is string => v !== null),
            ),
          ].sort();
          if (requestIds.length > 0) {
            await tx
              .select({ id: paymentRequests.id })
              .from(paymentRequests)
              .where(scoped(scope).where(paymentRequests, inArray(paymentRequests.id, requestIds)))
              .orderBy(asc(paymentRequests.id))
              .for('update');
          }
          const lineRows = await tx
            .select({ openItemId: payoutLines.openItemId })
            .from(payoutLines)
            .where(scoped(scope).where(payoutLines, inArray(payoutLines.payoutId, paidIds)));
          const itemIds = [
            ...new Set(lineRows.map((l) => l.openItemId).filter((v): v is string => v !== null)),
          ];
          const billIds =
            itemIds.length === 0
              ? []
              : [
                  ...new Set(
                    (
                      await tx
                        .select({ sourceId: openItems.sourceId })
                        .from(openItems)
                        .where(
                          and(
                            scoped(scope).where(openItems, inArray(openItems.id, itemIds)),
                            eq(openItems.sourceType, 'vendor_bill'),
                          ),
                        )
                    ).map((o) => o.sourceId),
                  ),
                ].sort();
          if (billIds.length > 0) {
            await tx
              .select({ id: vendorBills.id })
              .from(vendorBills)
              .where(scoped(scope).where(vendorBills, inArray(vendorBills.id, billIds)))
              .orderBy(asc(vendorBills.id))
              .for('update');
          }
          if (itemIds.length > 0) {
            await this.ledger.lockForMoneyCommand(tx, scope, [{ rank: 'open_item', ids: itemIds }]);
          }

          const now = this.clock();
          for (const item of [...paidItems].sort((a, b) =>
            a.payout.id.localeCompare(b.payout.id),
          )) {
            let version = item.payout.version;
            if (item.reference !== item.payout.bankReference) {
              const updatedRef = await updateVersioned(tx, payouts, item.payout.id, version, {
                bankReference: item.reference,
                updatedAt: now,
              });
              version = updatedRef.version;
            }
            await this.payouts.confirm(tx, scope, actor, item.payout.id, {
              expectedVersion: version,
              ...(soleReason !== null ? { soleEligibleReason: soleReason } : {}),
            });
          }

          for (const item of [...failedItems].sort((a, b) =>
            a.payout.id.localeCompare(b.payout.id),
          )) {
            await this.payouts.rejectInTx(tx, scope, actor, item.payout.id, {
              expectedVersion: item.payout.version,
              reason: item.failureReason,
            });
          }

          const total = sumAmounts(paidItems.map((i) => i.payout));
          const updated = await updateVersioned(tx, payoutBatches, id, body.expectedVersion, {
            status: 'confirmed',
            confirmedBy: confirmer,
            confirmedAt: now,
            totalAmount: total,
            updatedAt: now,
          });
          const meta: Record<string, string> = {};
          if (failedItems.length > 0) {
            meta.failedPayoutIds = failedItems.map((i) => i.payout.id).join(',');
          }
          if (soleReason !== null) {
            meta.soleEligibleReason = soleReason;
          }
          await this.audit.record(tx, {
            action: 'payables.payout_batch.confirmed',
            entityType: PAYOUT_BATCH_AUDIT_ENTITY,
            entityId: id,
            before: { status: batch.status },
            after: {
              status: 'confirmed',
              totalAmount: total,
              paid: paidItems.length,
              failed: failedItems.length,
            },
            ...(Object.keys(meta).length > 0 ? { meta } : {}),
          });
          return { status: 200, response: await this.detailOf(tx, scope, principal, updated) };
        },
      );
      return done.response;
    });
  }

  async cancel(
    id: string,
    body: CancelPayoutBatchBody,
    idempotencyKey: string,
  ): Promise<PayoutBatchDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    userOf(actor);
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command: 'payables.payout_batch.cancel', key: idempotencyKey, body: { id, ...body } },
        async () => {
          const batch = await this.lockBatch(tx, scope, id);
          assertSalaryAccess(principal, batch);
          if (batch.status !== 'draft' && batch.status !== 'exported') {
            throw invalidTransition(batch.status, 'cancelled');
          }
          if (batch.version !== body.expectedVersion) throw staleVersion();
          const now = this.clock();
          const rows = await this.batchPayouts(tx, scope, id, true);
          for (const row of rows) {
            await updateVersioned(tx, payouts, row.id, row.version, {
              batchId: null,
              updatedAt: now,
            });
          }
          const updated = await updateVersioned(tx, payoutBatches, id, body.expectedVersion, {
            status: 'cancelled',
            updatedAt: now,
          });
          await this.audit.record(tx, {
            action: 'payables.payout_batch.cancelled',
            entityType: PAYOUT_BATCH_AUDIT_ENTITY,
            entityId: id,
            before: { status: batch.status },
            after: { status: 'cancelled', payoutCount: rows.length },
          });
          return { status: 200, response: await this.detailOf(tx, scope, principal, updated) };
        },
      );
      return done.response;
    });
  }

  // ------------------------------------------------------------------------------------------ helpers

  private async lockBatch(tx: DbTransaction, scope: TxScope, id: string): Promise<PayoutBatchRow> {
    const [row] = await tx
      .select()
      .from(payoutBatches)
      .where(scoped(scope).where(payoutBatches, eq(payoutBatches.id, id)))
      .for('update');
    if (row === undefined) throw notFound();
    return row;
  }

  private batchPayouts(
    tx: DbTransaction,
    scope: TxScope,
    batchId: string,
    lock: boolean,
  ): Promise<PayoutRow[]> {
    const query = tx
      .select()
      .from(payouts)
      .where(scoped(scope).where(payouts, eq(payouts.batchId, batchId)))
      .orderBy(asc(payouts.id));
    return lock ? query.for('update') : query;
  }

  private async withoutCleanProof(
    tx: DbTransaction,
    scope: TxScope,
    payoutIds: readonly string[],
  ): Promise<string[]> {
    if (payoutIds.length === 0) return [];
    const links = await tx
      .select({ payoutId: payoutProofs.payoutId, documentId: payoutProofs.documentId })
      .from(payoutProofs)
      .where(scoped(scope).where(payoutProofs, inArray(payoutProofs.payoutId, [...payoutIds])));
    const proofsByPayout = new Map<string, string[]>();
    for (const link of links) {
      const list = proofsByPayout.get(link.payoutId) ?? [];
      list.push(link.documentId);
      proofsByPayout.set(link.payoutId, list);
    }
    const allDocIds = [...new Set(links.map((l) => l.documentId))];
    const cleanDocs = new Set<string>();
    if (allDocIds.length > 0) {
      const liveDocs = await tx
        .select({ id: documents.id })
        .from(documents)
        .where(
          and(
            scoped(scope).where(documents, inArray(documents.id, allDocIds)),
            isNull(documents.removedAt),
          ),
        );
      const liveSet = new Set(liveDocs.map((d) => d.id));
      const versions = await tx
        .select({
          documentId: documentVersions.documentId,
          version: documentVersions.version,
          status: documentVersions.status,
        })
        .from(documentVersions)
        .where(
          scoped(scope).where(documentVersions, inArray(documentVersions.documentId, allDocIds)),
        );
      const latest = new Map<string, { version: number; status: string }>();
      for (const v of versions) {
        if (v.status === 'rejected') continue;
        const seen = latest.get(v.documentId);
        if (seen === undefined || v.version > seen.version) latest.set(v.documentId, v);
      }
      for (const docId of allDocIds) {
        if (liveSet.has(docId) && latest.get(docId)?.status === 'clean') {
          cleanDocs.add(docId);
        }
      }
    }
    return [...payoutIds]
      .filter((id) => {
        const docs = proofsByPayout.get(id) ?? [];
        return docs.length === 0 || docs.some((docId) => !cleanDocs.has(docId));
      })
      .sort((a, b) => a.localeCompare(b));
  }

  private async toDtos(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal | undefined,
    rows: readonly PayoutBatchRow[],
  ): Promise<PayoutBatchDto[]> {
    if (rows.length === 0) return [];
    const accountIds = [...new Set(rows.map((r) => r.fromBankAccountId))];
    const batchIds = rows.map((r) => r.id);

    const accountNames = new Map(
      (
        await tx
          .select({ id: companyBankAccounts.id, name: companyBankAccounts.name })
          .from(companyBankAccounts)
          .where(
            scoped(scope).where(companyBankAccounts, inArray(companyBankAccounts.id, accountIds)),
          )
      ).map((a) => [a.id, a.name]),
    );
    const counts = new Map(
      (
        await tx
          .select({ batchId: payouts.batchId, n: count() })
          .from(payouts)
          .where(
            and(
              scoped(scope).where(payouts, inArray(payouts.batchId, batchIds)),
              ne(payouts.status, 'rejected'),
            ),
          )
          .groupBy(payouts.batchId)
      )
        .filter((r): r is { batchId: string; n: number } => r.batchId !== null)
        .map((r) => [r.batchId, Number(r.n)]),
    );
    const formatSetting = await readSetting(tx, scope, 'payables.bank_file_format_confirmed');
    const formatConfirmed = formatSetting.value === true;
    const mayReadSalary = principal === undefined || can(principal, 'payroll.payout.read').allowed;

    return rows.map((row) => ({
      id: row.id,
      number: row.number,
      seq: Number(row.seq),
      fiscalYear: row.fiscalYear,
      fromBankAccountId: row.fromBankAccountId,
      currency: row.currency,
      status: row.status,
      containsSalary: row.containsSalary,
      exportDocumentId: row.containsSalary && !mayReadSalary ? null : row.exportDocumentId,
      exportedAt: isoOrNull(row.exportedAt),
      exportedBy: row.exportedBy,
      exportCount: row.exportCount,
      totalAmount: row.totalAmount,
      confirmedBy: row.confirmedBy,
      confirmedAt: isoOrNull(row.confirmedAt),
      createdBy: row.createdBy,
      version: row.version,
      createdAt: iso(row.createdAt),
      updatedAt: iso(row.updatedAt),
      fromAccountName: accountNames.get(row.fromBankAccountId) ?? 'Unknown account',
      payoutCount: counts.get(row.id) ?? 0,
      formatConfirmed,
    }));
  }

  async detailInTx(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal | undefined,
    batchId: string,
  ): Promise<PayoutBatchDetailDto> {
    const [row] = await tx
      .select()
      .from(payoutBatches)
      .where(scoped(scope).where(payoutBatches, eq(payoutBatches.id, batchId)));
    if (row === undefined) throw notFound();
    return this.detailOf(tx, scope, principal, row);
  }

  private async detailOf(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal | undefined,
    row: PayoutBatchRow,
  ): Promise<PayoutBatchDetailDto> {
    const [dto] = await this.toDtos(tx, scope, principal, [row]);
    if (dto === undefined) throw new Error(`payout batch ${row.id} failed to serialize`);
    const ordered = fileOrder(await this.batchPayouts(tx, scope, row.id, false));
    const orderedIds = ordered.map((payout) => payout.id);
    const kindRows =
      orderedIds.length === 0
        ? []
        : await tx
            .select({ payoutId: payoutLines.payoutId, sourceKind: payoutLines.sourceKind })
            .from(payoutLines)
            .where(scoped(scope).where(payoutLines, inArray(payoutLines.payoutId, orderedIds)));
    const kindsByPayout = new Map<string, PayoutLineSourceKind[]>();
    for (const kindRow of kindRows) {
      const list = kindsByPayout.get(kindRow.payoutId) ?? [];
      list.push(kindRow.sourceKind);
      kindsByPayout.set(kindRow.payoutId, list);
    }
    const payoutDtos = (await this.payoutRead.toDto(tx, scope, ordered))
      .map((d) => redactPayout(principal, d, kindsByPayout.get(d.id) ?? []))
      .filter((d): d is PayoutDto => d !== null);
    const recordedIds = ordered.filter((p) => p.status === 'recorded').map((p) => p.id);
    const payoutIdsWithoutProof =
      row.status === 'draft' || row.status === 'exported'
        ? await this.withoutCleanProof(tx, scope, recordedIds)
        : [];
    return {
      ...dto,
      payouts: payoutDtos,
      payoutIdsWithoutProof,
    };
  }

  private async soleEligibleToConfirm(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    batch: Pick<PayoutBatchRow, 'createdBy' | 'exportedBy'>,
  ): Promise<boolean> {
    if (!principal.roles.includes('founder')) return false;
    const now = await liveGrantsOf(
      tx,
      { users: new SqlUsersStore(this.db), grants: this.roleCache },
      scope,
      principal.userId,
    );
    if (now.status !== 'active' || !now.roles.includes('founder')) return false;
    const excludeUserIds = [
      ...new Set(
        [principal.userId, batch.createdBy, batch.exportedBy].filter(
          (id): id is string => id !== null,
        ),
      ),
    ];
    const others = await otherEligibleUsers(
      tx,
      { grants: this.roleCache.tableOn(tx) },
      scope,
      'payables.payout.confirm',
      { excludeUserIds, entityScoped: true },
    );
    return isSoleEligible(principal.roles, others);
  }
}

function fileOrder(rows: readonly PayoutRow[]): PayoutRow[] {
  return [...rows].sort(
    (a, b) =>
      a.paidOn.localeCompare(b.paidOn) ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      a.id.localeCompare(b.id),
  );
}

function sumAmounts(rows: readonly Pick<PayoutRow, 'amount'>[]): string {
  const sum = rows.reduce((acc, r) => acc.plus(parseDecimal(r.amount)), parseDecimal('0'));
  return moneyToString(roundMoney(sum));
}

function assertMayRead(principal: Principal): void {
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

function assertSalaryAccess(
  principal: Principal,
  batch: Pick<PayoutBatchRow, 'containsSalary'>,
): void {
  if (batch.containsSalary && !can(principal, 'payroll.payout.read').allowed) {
    throw new ForbiddenException({
      code: 'forbidden',
      message: 'Your roles do not include salary payments',
    });
  }
}

function userOf(actor: Actor): string {
  if (actor.kind !== 'user') {
    throw new ForbiddenException({ code: 'forbidden', reason: 'no_permission' });
  }
  return actor.id;
}
