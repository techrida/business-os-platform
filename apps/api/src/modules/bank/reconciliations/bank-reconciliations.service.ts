import type {
  BankReconciliationDetailDto,
  BankReconciliationDto,
  BankReconciliationListQuery,
  ExcludeStatementLineBody,
  MatchBody,
  ReopenReconciliationBody,
  StartBankReconciliationBody,
  UnmatchBody,
  VersionBody,
} from '@bos/contracts';
import { BANK_RECONCILIATION_DOCUMENT_TYPE } from '@bos/contracts';
import {
  bankMatchGroups,
  bankMatchItems,
  bankReconciliations,
  bankStatementLines,
  companyBankAccounts,
  fiscalPeriods,
  scoped,
  users,
} from '@bos/db';
import { Dec } from '@bos/money-rules';
import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, desc, eq, gt, gte, inArray, lte, max, ne, sql } from 'drizzle-orm';

import { ApprovalsService } from '../../approvals/requests.service';
import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { DB, type Db } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { readTxContext } from '../../../platform/documents/tx-context';
import {
  READ_ONLY,
  withTx,
  type Actor,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { LedgerError } from '../../ledger/ledger-error';
import {
  bookSigned,
  reconciliationDto,
  statementSigned,
  type BankReconciliationRow,
  type BankReconciliationSnapshot,
} from './bank-reconciliation.rules';
import { BankReconciliationReader } from './bank-reconciliation.reader';
import { BankReconciliationsCaller } from './bank-reconciliations.caller';

export const BANK_RECONCILIATION_ERROR_CODES = {
  RECONCILIATION_OPEN_EXISTS: HttpStatus.CONFLICT,
  RECONCILIATION_DATE_BEFORE_LAST: HttpStatus.CONFLICT,
  MATCH_ITEM_TAKEN: HttpStatus.CONFLICT,
  MATCH_AMOUNT_MISMATCH: HttpStatus.UNPROCESSABLE_ENTITY,
  RECONCILIATION_NOT_BALANCED: HttpStatus.CONFLICT,
  RECONCILIATION_LATER_EXISTS: HttpStatus.CONFLICT,
  NO_ELIGIBLE_APPROVER: HttpStatus.UNPROCESSABLE_ENTITY,
} as const;

export type BankReconciliationErrorCode = keyof typeof BANK_RECONCILIATION_ERROR_CODES;

export class BankReconciliationError extends HttpException {
  constructor(
    readonly code: BankReconciliationErrorCode,
    message: string,
    readonly details?: Record<string, string | number>,
  ) {
    super(
      { code, message, ...(details ? { details } : {}) },
      BANK_RECONCILIATION_ERROR_CODES[code],
    );
  }
}

export const BANK_RECONCILIATION_AUDIT_ENTITY = 'bank_reconciliations';

class NoEligibleApprover extends Error {}

type CommandWork<T> = (
  tx: DbTransaction,
  scope: TxScope,
  actor: Actor,
  principal: Principal,
) => Promise<T>;

@Injectable()
export class BankReconciliationsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: BankReconciliationsCaller,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly approvals: ApprovalsService,
    private readonly reader: BankReconciliationReader,
  ) {}

  async list(query: BankReconciliationListQuery): Promise<{
    rows: BankReconciliationDto[];
    total: number;
  }> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rec = bankReconciliations;
        const account = companyBankAccounts;
        const filters = [
          query.bankAccountId === undefined
            ? undefined
            : eq(rec.bankAccountId, query.bankAccountId),
          query.status === undefined ? undefined : eq(rec.status, query.status),
          can(principal, 'payroll.payout.read').allowed
            ? undefined
            : eq(account.isPayrollAccount, false),
        ].filter((filter): filter is NonNullable<typeof filter> => filter !== undefined);
        const where = and(scoped(scope).where(rec), ...filters);
        const accountJoin = and(
          eq(account.tenantId, rec.tenantId),
          eq(account.organizationId, rec.organizationId),
          eq(account.id, rec.bankAccountId),
        );
        const userJoin = and(eq(users.tenantId, rec.tenantId), eq(users.id, rec.preparedBy));
        const rows = await tx
          .select({
            row: rec,
            bankAccountName: account.name,
            preparedByName: users.displayName,
            preparedByEmail: users.email,
          })
          .from(rec)
          .innerJoin(account, accountJoin)
          .innerJoin(users, userJoin)
          .where(where)
          .orderBy(desc(rec.asOfDate), desc(rec.createdAt), desc(rec.id))
          .limit(query.limit)
          .offset(query.offset);
        const [count] = await tx
          .select({ total: sql<number>`count(*)::int` })
          .from(rec)
          .innerJoin(account, accountJoin)
          .where(where);
        return {
          rows: await Promise.all(
            rows.map(async ({ row, bankAccountName, preparedByName, preparedByEmail }) => {
              const difference =
                row.status === 'approved' && row.snapshot !== null
                  ? (row.snapshot as { difference: string }).difference
                  : (await this.reader.difference(tx, scope, row)).difference;
              return reconciliationDto(row, {
                bankAccountName,
                preparedByName: preparedByName ?? preparedByEmail ?? 'Unknown person',
                difference,
              });
            }),
          ),
          total: count?.total ?? 0,
        };
      },
      READ_ONLY,
    );
  }

  async get(id: string): Promise<BankReconciliationDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const rec = await this.reconciliation(tx, scope, id);
        const account = await this.reader.account(tx, scope, rec.bankAccountId);
        this.assertPayrollAccess(principal, account, 'Reconciliation not found');
        return this.reader.detail(tx, scope, principal, rec);
      },
      READ_ONLY,
    );
  }

  async start(
    body: StartBankReconciliationBody,
    key: string,
  ): Promise<BankReconciliationDetailDto> {
    try {
      return await this.command(
        'bank.reconciliation.start',
        key,
        null,
        body,
        201,
        async (tx, scope, actor, principal) => {
          const account = await this.reader.account(tx, scope, body.bankAccountId);
          if (account === undefined || account.status !== 'active') {
            throw this.notFound('Bank account not found');
          }
          this.assertPayrollAccess(principal, account, 'Bank account not found');
          const [open] = await tx
            .select({ id: bankReconciliations.id })
            .from(bankReconciliations)
            .where(
              scoped(scope).where(
                bankReconciliations,
                and(
                  eq(bankReconciliations.bankAccountId, account.id),
                  ne(bankReconciliations.status, 'approved'),
                ),
              ),
            )
            .limit(1);
          if (open !== undefined) {
            throw new BankReconciliationError(
              'RECONCILIATION_OPEN_EXISTS',
              'This account already has a reconciliation in progress',
              { reconciliationId: open.id },
            );
          }
          const [latest] = await tx
            .select({ asOfDate: max(bankReconciliations.asOfDate) })
            .from(bankReconciliations)
            .where(
              scoped(scope).where(
                bankReconciliations,
                and(
                  eq(bankReconciliations.bankAccountId, account.id),
                  eq(bankReconciliations.status, 'approved'),
                ),
              ),
            );
          if (
            latest?.asOfDate !== null &&
            latest?.asOfDate !== undefined &&
            body.asOfDate <= latest.asOfDate
          ) {
            throw new BankReconciliationError(
              'RECONCILIATION_DATE_BEFORE_LAST',
              `The last reconciliation of this account is dated ${latest.asOfDate}; choose a later date`,
            );
          }
          const bookBalance = await this.reader.bookBalance(
            tx,
            scope,
            account.glAccountId,
            account.currency,
            body.asOfDate,
          );
          const statementBalance = new Dec(body.statementBalance).toFixed(2);
          const [row] = await tx
            .insert(bankReconciliations)
            .values({
              ...scope,
              bankAccountId: account.id,
              asOfDate: body.asOfDate,
              statementBalance,
              bookBalance,
              preparedBy: actor.id,
            })
            .returning();
          if (row === undefined) throw new Error('Reconciliation was not inserted');
          await this.audit.record(tx, {
            action: 'bank.reconciliation.started',
            entityType: BANK_RECONCILIATION_AUDIT_ENTITY,
            entityId: row.id,
            after: {
              bankAccountId: account.id,
              asOfDate: row.asOfDate,
              statementBalance,
              bookBalance,
            },
          });
          return this.reader.detail(tx, scope, principal, row);
        },
      );
    } catch (error) {
      const pg = error as {
        cause?: { code?: string; constraint?: string };
        code?: string;
        constraint?: string;
      };
      if (
        (pg.cause?.code ?? pg.code) === '23505' &&
        (pg.cause?.constraint ?? pg.constraint) ===
          'bank_reconciliations_tenant_org_account_open_unique'
      ) {
        throw new BankReconciliationError(
          'RECONCILIATION_OPEN_EXISTS',
          'This account already has a reconciliation in progress',
        );
      }
      throw error;
    }
  }

  async match(id: string, body: MatchBody, key: string): Promise<BankReconciliationDetailDto> {
    return this.command(
      'bank.reconciliation.match',
      key,
      id,
      body,
      200,
      async (tx, scope, actor, principal) => {
        const rec = await this.lockReconciliation(tx, scope, id);
        const account = await this.reader.account(tx, scope, rec.bankAccountId);
        this.assertPayrollAccess(principal, account, 'Reconciliation not found');
        this.assertVersion(rec, body.expectedVersion);
        this.assertInProgress(rec, 'matched');

        const difference = await this.reader.difference(tx, scope, rec);
        const selectedStatementIds = [...new Set(body.statementLineIds)];
        const selectedJournalIds = [...new Set(body.journalLineIds)];
        const batchMap = await this.reader.salaryBatches(
          tx,
          scope,
          difference.open.book.map((line) => line.journalLineId),
        );
        const selectedBatchIds = new Set(
          selectedJournalIds.flatMap((journalLineId) => {
            const batch = batchMap.get(journalLineId);
            return batch === undefined ? [] : [batch.batchId];
          }),
        );
        for (const line of difference.open.book) {
          const batch = batchMap.get(line.journalLineId);
          if (batch !== undefined && selectedBatchIds.has(batch.batchId)) {
            selectedJournalIds.push(line.journalLineId);
          }
        }
        const journalIds = [...new Set(selectedJournalIds)];
        const statementsById = new Map(difference.open.statement.map((line) => [line.id, line]));
        const booksById = new Map(difference.open.book.map((line) => [line.journalLineId, line]));
        const statementLines = selectedStatementIds.map((lineId) => statementsById.get(lineId));
        const bookLines = journalIds.map((lineId) => booksById.get(lineId));
        if (
          statementLines.some(
            (line) =>
              line === undefined ||
              line.matchState !== 'unmatched' ||
              difference.open.matchedStatementIds.has(line.id),
          ) ||
          bookLines.some(
            (line) =>
              line === undefined || difference.open.matchedJournalIds.has(line.journalLineId),
          )
        ) {
          throw new BankReconciliationError(
            'MATCH_ITEM_TAKEN',
            'A line you chose is already matched',
          );
        }

        const lockedStatements = await tx
          .select({ id: bankStatementLines.id, matchState: bankStatementLines.matchState })
          .from(bankStatementLines)
          .where(
            scoped(scope).where(
              bankStatementLines,
              and(
                eq(bankStatementLines.bankAccountId, rec.bankAccountId),
                inArray(bankStatementLines.id, selectedStatementIds),
              ),
            ),
          )
          .orderBy(asc(bankStatementLines.id))
          .for('update');
        if (
          lockedStatements.length !== selectedStatementIds.length ||
          lockedStatements.some((line) => line.matchState !== 'unmatched')
        ) {
          throw new BankReconciliationError(
            'MATCH_ITEM_TAKEN',
            'A line you chose is already matched',
          );
        }

        const statementTotal = statementLines
          .reduce((total, line) => total.plus(statementSigned(line!)), new Dec(0))
          .toFixed(2);
        const bookTotal = bookLines
          .reduce((total, line) => total.plus(bookSigned(line!)), new Dec(0))
          .toFixed(2);
        if (statementTotal !== bookTotal) {
          throw new BankReconciliationError(
            'MATCH_AMOUNT_MISMATCH',
            'The statement and book lines do not add up to the same amount',
            { statementTotal, bookTotal },
          );
        }

        const [group] = await tx
          .insert(bankMatchGroups)
          .values({ ...scope, reconciliationId: rec.id, createdBy: actor.id })
          .returning();
        if (group === undefined) throw new Error('Match group was not inserted');
        await tx.insert(bankMatchItems).values([
          ...selectedStatementIds.map((statementLineId) => ({
            ...scope,
            groupId: group.id,
            statementLineId,
            journalLineId: null,
          })),
          ...journalIds.map((journalLineId) => ({
            ...scope,
            groupId: group.id,
            statementLineId: null,
            journalLineId,
          })),
        ]);
        await tx
          .update(bankStatementLines)
          .set({ matchState: 'matched', updatedAt: new Date() })
          .where(
            scoped(scope).where(
              bankStatementLines,
              inArray(bankStatementLines.id, selectedStatementIds),
            ),
          );
        const updated = await this.bumpVersion(tx, scope, rec, body.expectedVersion);
        await this.audit.record(tx, {
          action: 'bank.reconciliation.matched',
          entityType: BANK_RECONCILIATION_AUDIT_ENTITY,
          entityId: rec.id,
          after: {
            groupId: group.id,
            statementLineIds: selectedStatementIds.join(','),
            journalLineIds: journalIds.join(','),
          },
        });
        return this.reader.detail(tx, scope, principal, updated);
      },
    );
  }

  async unmatch(id: string, body: UnmatchBody, key: string): Promise<BankReconciliationDetailDto> {
    return this.command(
      'bank.reconciliation.unmatch',
      key,
      id,
      body,
      200,
      async (tx, scope, actor, principal) => {
        const rec = await this.lockReconciliation(tx, scope, id);
        const account = await this.reader.account(tx, scope, rec.bankAccountId);
        this.assertPayrollAccess(principal, account, 'Reconciliation not found');
        this.assertVersion(rec, body.expectedVersion);
        this.assertInProgress(rec, 'unmatched');
        const [group] = await tx
          .select({ id: bankMatchGroups.id })
          .from(bankMatchGroups)
          .where(
            scoped(scope).where(
              bankMatchGroups,
              and(
                eq(bankMatchGroups.id, body.groupId),
                eq(bankMatchGroups.reconciliationId, rec.id),
                eq(bankMatchGroups.status, 'matched'),
              ),
            ),
          )
          .limit(1);
        if (group === undefined) throw this.notFound('Match not found');
        const statementItems = await tx
          .select({ statementLineId: bankMatchItems.statementLineId })
          .from(bankMatchItems)
          .where(
            scoped(scope).where(
              bankMatchItems,
              and(
                eq(bankMatchItems.groupId, group.id),
                sql`${bankMatchItems.statementLineId} IS NOT NULL`,
              ),
            ),
          );
        const statementIds = statementItems.flatMap((item) =>
          item.statementLineId === null ? [] : [item.statementLineId],
        );
        if (statementIds.length > 0) {
          await tx
            .select({ id: bankStatementLines.id })
            .from(bankStatementLines)
            .where(
              scoped(scope).where(bankStatementLines, inArray(bankStatementLines.id, statementIds)),
            )
            .orderBy(asc(bankStatementLines.id))
            .for('update');
          await tx
            .update(bankStatementLines)
            .set({ matchState: 'unmatched', updatedAt: new Date() })
            .where(
              scoped(scope).where(bankStatementLines, inArray(bankStatementLines.id, statementIds)),
            );
        }
        await tx
          .update(bankMatchGroups)
          .set({ status: 'unmatched', updatedAt: new Date() })
          .where(scoped(scope).where(bankMatchGroups, eq(bankMatchGroups.id, group.id)));
        const updated = await this.bumpVersion(tx, scope, rec, body.expectedVersion);
        await this.audit.record(tx, {
          action: 'bank.reconciliation.unmatched',
          entityType: BANK_RECONCILIATION_AUDIT_ENTITY,
          entityId: rec.id,
          after: { groupId: group.id },
        });
        return this.reader.detail(tx, scope, principal, updated);
      },
    );
  }

  exclude(
    _id: string,
    _body: ExcludeStatementLineBody,
    _key: string,
  ): Promise<BankReconciliationDetailDto> {
    return this.command(
      'bank.reconciliation.exclude',
      _key,
      _id,
      _body,
      200,
      async (tx, scope, _actor, principal) => {
        const rec = await this.lockReconciliation(tx, scope, _id);
        const account = await this.reader.account(tx, scope, rec.bankAccountId);
        this.assertPayrollAccess(principal, account, 'Reconciliation not found');
        this.assertVersion(rec, _body.expectedVersion);
        this.assertInProgress(rec, 'excluded');
        const difference = await this.reader.difference(tx, scope, rec);
        const line = difference.open.statement.find(
          (candidate) => candidate.id === _body.statementLineId,
        );
        if (line === undefined || line.matchState !== 'unmatched') {
          throw new BankReconciliationError(
            'MATCH_ITEM_TAKEN',
            'A line you chose is already matched',
          );
        }
        const [locked] = await tx
          .select({ matchState: bankStatementLines.matchState })
          .from(bankStatementLines)
          .where(
            scoped(scope).where(
              bankStatementLines,
              and(
                eq(bankStatementLines.id, _body.statementLineId),
                eq(bankStatementLines.bankAccountId, rec.bankAccountId),
              ),
            ),
          )
          .for('update');
        if (locked?.matchState !== 'unmatched') {
          throw new BankReconciliationError(
            'MATCH_ITEM_TAKEN',
            'A line you chose is already matched',
          );
        }
        await tx
          .update(bankStatementLines)
          .set({ matchState: 'excluded', excludedReason: _body.reason, updatedAt: new Date() })
          .where(
            scoped(scope).where(
              bankStatementLines,
              eq(bankStatementLines.id, _body.statementLineId),
            ),
          );
        const updated = await this.bumpVersion(tx, scope, rec, _body.expectedVersion);
        await this.audit.record(tx, {
          action: 'bank.reconciliation.line_excluded',
          entityType: BANK_RECONCILIATION_AUDIT_ENTITY,
          entityId: rec.id,
          after: { statementLineId: _body.statementLineId, reason: _body.reason },
        });
        return this.reader.detail(tx, scope, principal, updated);
      },
    );
  }

  async submit(id: string, body: VersionBody, key: string): Promise<BankReconciliationDetailDto> {
    try {
      return await this.command(
        'bank.reconciliation.submit',
        key,
        id,
        body,
        200,
        async (tx, scope, actor, principal) => {
          const rec = await this.lockReconciliation(tx, scope, id);
          const account = await this.reader.account(tx, scope, rec.bankAccountId);
          this.assertPayrollAccess(principal, account, 'Reconciliation not found');
          if (account === undefined) throw this.notFound('Reconciliation not found');
          this.assertVersion(rec, body.expectedVersion);
          this.assertInProgress(rec, 'submitted');
          const difference = await this.reader.difference(tx, scope, rec);
          if (difference.difference !== '0.00') {
            throw new BankReconciliationError(
              'RECONCILIATION_NOT_BALANCED',
              'The difference must be 0.00 to submit',
              { difference: difference.difference },
            );
          }
          const timingStatement = difference.open.statement.filter(
            (line) => !difference.open.matchedStatementIds.has(line.id),
          );
          const timingBook = difference.open.book.filter(
            (line) => !difference.open.matchedJournalIds.has(line.journalLineId),
          );
          const approval = await this.approvals.submit(tx, {
            documentType: BANK_RECONCILIATION_DOCUMENT_TYPE,
            documentId: rec.id,
            title: `Bank reconciliation: ${account.name} to ${rec.asOfDate}`,
            snapshot: {
              bankAccountName: account.name,
              asOfDate: rec.asOfDate,
              statementBalance: rec.statementBalance,
              bookBalance: difference.bookBalance,
              difference: difference.difference,
              timingStatementLines: timingStatement.length,
              timingBookLines: timingBook.length,
            },
            facts: {},
            requesterUserId: actor.id,
            submittedByUserId: actor.id,
            sodUserIds: [...new Set([rec.preparedBy, actor.id])],
          });
          if (approval.status === 'blocked') throw new NoEligibleApprover();
          const updated = await this.updateVersion(tx, scope, rec, body.expectedVersion, {
            status: 'pending_approval',
            approvalRequestId: approval.requestId,
            bookBalance: difference.bookBalance,
          });
          await this.audit.record(tx, {
            action: 'bank.reconciliation.submitted',
            entityType: BANK_RECONCILIATION_AUDIT_ENTITY,
            entityId: rec.id,
            after: {
              status: 'pending_approval',
              approvalRequestId: approval.requestId,
              bookBalance: difference.bookBalance,
            },
          });
          return this.reader.detail(tx, scope, principal, updated);
        },
      );
    } catch (error) {
      if (error instanceof NoEligibleApprover) {
        throw new BankReconciliationError(
          'NO_ELIGIBLE_APPROVER',
          'No other Finance person can approve this reconciliation. Ask an administrator to add one.',
        );
      }
      throw error;
    }
  }

  reopen(
    id: string,
    body: ReopenReconciliationBody,
    key: string,
  ): Promise<BankReconciliationDetailDto> {
    return this.command(
      'bank.reconciliation.reopen',
      key,
      id,
      body,
      200,
      async (tx, scope, _actor, principal) => {
        const rec = await this.lockReconciliation(tx, scope, id);
        const account = await this.reader.account(tx, scope, rec.bankAccountId);
        this.assertPayrollAccess(principal, account, 'Reconciliation not found');
        if (!can(principal, 'bank.entry.confirm').allowed) {
          throw new ForbiddenException({
            code: 'forbidden',
            message: 'Forbidden',
            reason: 'no_permission',
          });
        }
        this.assertVersion(rec, body.expectedVersion);
        if (rec.status !== 'approved') {
          throw new ConflictException({
            code: 'invalid_transition',
            message: `A ${rec.status} reconciliation cannot be reopened`,
          });
        }
        const [later] = await tx
          .select({ id: bankReconciliations.id })
          .from(bankReconciliations)
          .where(
            scoped(scope).where(
              bankReconciliations,
              and(
                eq(bankReconciliations.bankAccountId, rec.bankAccountId),
                eq(bankReconciliations.status, 'approved'),
                gt(bankReconciliations.asOfDate, rec.asOfDate),
              ),
            ),
          )
          .limit(1);
        if (later !== undefined) {
          throw new BankReconciliationError(
            'RECONCILIATION_LATER_EXISTS',
            'Only the latest reconciliation of this account can be reopened',
          );
        }
        const [open] = await tx
          .select({ id: bankReconciliations.id })
          .from(bankReconciliations)
          .where(
            scoped(scope).where(
              bankReconciliations,
              and(
                eq(bankReconciliations.bankAccountId, rec.bankAccountId),
                ne(bankReconciliations.status, 'approved'),
              ),
            ),
          )
          .limit(1);
        if (open !== undefined) {
          throw new BankReconciliationError(
            'RECONCILIATION_OPEN_EXISTS',
            'This account already has a reconciliation in progress',
            { reconciliationId: open.id },
          );
        }
        const [period] = await tx
          .select({ name: fiscalPeriods.name, status: fiscalPeriods.status })
          .from(fiscalPeriods)
          .where(
            scoped(scope).where(
              fiscalPeriods,
              and(
                lte(fiscalPeriods.startDate, rec.asOfDate),
                gte(fiscalPeriods.endDate, rec.asOfDate),
              ),
            ),
          )
          .limit(1);
        if (period?.status === 'hard_closed') {
          throw new LedgerError('PERIOD_CLOSED', `${period.name} is closed`, {
            periodName: period.name,
            accountingDate: rec.asOfDate,
          });
        }
        const updated = await this.updateVersion(tx, scope, rec, body.expectedVersion, {
          status: 'in_progress',
          approvedAt: null,
          snapshot: null,
          reopenReason: body.reason,
        });
        await this.audit.record(tx, {
          action: 'bank.reconciliation.reopened',
          entityType: BANK_RECONCILIATION_AUDIT_ENTITY,
          entityId: rec.id,
          before: { status: 'approved' },
          after: { status: 'in_progress' },
          meta: { reason: body.reason },
        });
        return this.reader.detail(tx, scope, principal, updated);
      },
    );
  }

  async applyApproved(tx: DbTransaction, reconciliationId: string): Promise<void> {
    const context = await readTxContext(tx);
    const rec = await this.lockReconciliation(tx, context.scope, reconciliationId);
    if (rec.status !== 'pending_approval') return;
    const difference = await this.reader.difference(tx, context.scope, rec);
    if (difference.difference !== '0.00') {
      throw new BankReconciliationError(
        'RECONCILIATION_NOT_BALANCED',
        'The difference must be 0.00 to submit',
        { difference: difference.difference },
      );
    }
    const snapshot: BankReconciliationSnapshot = {
      statementBalance: rec.statementBalance,
      bookBalance: difference.bookBalance,
      difference: difference.difference,
      startDate: await this.reader.startDate(tx, context.scope, rec.bankAccountId),
      groups: difference.open.groups,
      timingStatementLineIds: difference.open.statement
        .filter((line) => !difference.open.matchedStatementIds.has(line.id))
        .map((line) => line.id),
      timingJournalLineIds: difference.open.book
        .filter((line) => !difference.open.matchedJournalIds.has(line.journalLineId))
        .map((line) => line.journalLineId),
      approvedBy: context.actorId,
    };
    const updated = await this.updateVersion(tx, context.scope, rec, rec.version, {
      status: 'approved',
      approvedAt: new Date(),
      snapshot: snapshot as unknown as Record<string, unknown>,
      bookBalance: difference.bookBalance,
    });
    await this.audit.record(tx, {
      action: 'bank.reconciliation.approved',
      entityType: BANK_RECONCILIATION_AUDIT_ENTITY,
      entityId: rec.id,
      after: { status: 'approved' },
    });
    await this.notify.notifyUser(tx, {
      userId: rec.preparedBy,
      title: 'Bank reconciliation approved',
      body: `${difference.account.name} to ${rec.asOfDate}`,
      link: `/accounting/bank/${rec.bankAccountId}/reconcile/${rec.id}`,
      dedupeKey: `bank.reconciliation:${rec.id}:${updated.version}:decided`,
    });
  }

  async markReturned(tx: DbTransaction, reconciliationId: string): Promise<void> {
    const context = await readTxContext(tx);
    const rec = await this.lockReconciliation(tx, context.scope, reconciliationId);
    if (rec.status !== 'pending_approval') return;
    const account = await this.reader.account(tx, context.scope, rec.bankAccountId);
    const updated = await this.updateVersion(tx, context.scope, rec, rec.version, {
      status: 'in_progress',
    });
    await this.audit.record(tx, {
      action: 'bank.reconciliation.returned',
      entityType: BANK_RECONCILIATION_AUDIT_ENTITY,
      entityId: rec.id,
      before: { status: 'pending_approval' },
      after: { status: 'in_progress' },
    });
    await this.notify.notifyUser(tx, {
      userId: rec.preparedBy,
      title: 'Bank reconciliation returned',
      body: `${account?.name ?? 'Bank account'} to ${rec.asOfDate}`,
      link: `/accounting/bank/${rec.bankAccountId}/reconcile/${rec.id}`,
      dedupeKey: `bank.reconciliation:${rec.id}:${updated.version}:decided`,
    });
  }

  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: CommandWork<T>,
  ): Promise<T> {
    const { scope, actor, principal } = this.caller.current();
    if (actor.kind !== 'user') {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: 'no_permission',
      });
    }
    return withTx(this.db, scope, actor, async (tx) => {
      const result = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx, scope, actor, principal) }),
      );
      return result.response;
    });
  }

  private async reconciliation(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<BankReconciliationRow> {
    const [row] = await tx
      .select()
      .from(bankReconciliations)
      .where(scoped(scope).where(bankReconciliations, eq(bankReconciliations.id, id)))
      .limit(1);
    if (row === undefined) throw this.notFound('Reconciliation not found');
    return row;
  }

  private async lockReconciliation(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<BankReconciliationRow> {
    const [row] = await tx
      .select()
      .from(bankReconciliations)
      .where(scoped(scope).where(bankReconciliations, eq(bankReconciliations.id, id)))
      .for('update');
    if (row === undefined) throw this.notFound('Reconciliation not found');
    return row;
  }

  private assertVersion(rec: BankReconciliationRow, expectedVersion: number): void {
    if (rec.version !== expectedVersion) {
      throw new ConflictException({
        code: 'conflict',
        message: 'This reconciliation changed since you opened it',
      });
    }
  }

  private assertInProgress(rec: BankReconciliationRow, verb: string): void {
    if (rec.status !== 'in_progress') {
      throw new ConflictException({
        code: 'invalid_transition',
        message: `A ${rec.status} reconciliation cannot be ${verb}`,
      });
    }
  }

  private async bumpVersion(
    tx: DbTransaction,
    scope: TxScope,
    rec: BankReconciliationRow,
    expectedVersion: number,
  ): Promise<BankReconciliationRow> {
    return this.updateVersion(tx, scope, rec, expectedVersion, {});
  }

  private async updateVersion(
    tx: DbTransaction,
    scope: TxScope,
    rec: BankReconciliationRow,
    expectedVersion: number,
    changes: Partial<BankReconciliationRow>,
  ): Promise<BankReconciliationRow> {
    this.assertVersion(rec, expectedVersion);
    const [updated] = await tx
      .update(bankReconciliations)
      .set({ ...changes, version: rec.version + 1, updatedAt: new Date() })
      .where(
        scoped(scope).where(
          bankReconciliations,
          and(eq(bankReconciliations.id, rec.id), eq(bankReconciliations.version, expectedVersion)),
        ),
      )
      .returning();
    if (updated === undefined) {
      throw new ConflictException({
        code: 'conflict',
        message: 'This reconciliation changed since you opened it',
      });
    }
    return updated;
  }

  private assertPayrollAccess(
    principal: Principal | undefined,
    account: { isPayrollAccount: boolean } | undefined,
    notFoundMessage: 'Reconciliation not found' | 'Bank account not found',
  ): void {
    if (
      account?.isPayrollAccount === true &&
      !(principal !== undefined && can(principal, 'payroll.payout.read').allowed)
    ) {
      throw this.notFound(notFoundMessage);
    }
  }

  private notFound(message: string): NotFoundException {
    return new NotFoundException({ code: 'not_found', message });
  }
}
