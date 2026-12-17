import {
  GL_MANUAL_JOURNAL_DOCUMENT_TYPE,
  ManualJournalDetailDtoSchema,
  WorkflowSpecSchema,
  type CreateManualJournalBody,
  type ManualJournalDetailDto,
  type ManualJournalDto,
  type ManualJournalLineInput,
  type ManualJournalListQuery,
  type ReverseManualJournalBody,
  type UpdateManualJournalBody,
  type VersionBody,
} from '@bos/contracts';
import {
  costCenters,
  departments,
  documents,
  fiscalPeriods,
  glAccounts,
  glBooks,
  journals,
  manualJournalLines,
  manualJournals,
  parties,
  projects,
  scoped,
  users,
  type ManualJournalLineRow,
  type ManualJournalRow,
} from '@bos/db';
import { Dec, moneyToString, parseMoney, toNpr } from '@bos/money-rules';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, count, desc, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import { AuditService } from '../../../platform/audit/audit.service';
import { can } from '../../../platform/authz/can';
import { DB, type Db } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import {
  READ_ONLY,
  type Actor,
  type DbTransaction,
  type TxScope,
  withTx,
} from '../../../platform/db/tx';
import { readTxContext } from '../../../platform/documents/tx-context';
import { GlBooksError } from '../books/gl-books.errors';
import { LedgerError, LedgerService } from '../../ledger/ledger.service';
import { PeriodGuard } from '../../ledger/period-guard';
import { ApprovalsService } from '../../approvals/requests.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { GlManualJournalsCaller } from './gl-manual-journals.caller';
import {
  manualJournalDto,
  manualJournalFactsOf,
  manualJournalLineDto,
  manualJournalPostingEvent,
  manualJournalSnapshot,
  reversalMemo,
  sidesTotal,
  swapSide,
} from './gl-manual-journals.rules';

export const MANUAL_JOURNAL_ERROR_CODES = {
  manual_journal_account_invalid: HttpStatus.UNPROCESSABLE_ENTITY,
  manual_journal_unbalanced: HttpStatus.UNPROCESSABLE_ENTITY,
  manual_journal_control_account: HttpStatus.UNPROCESSABLE_ENTITY,
  manual_journal_already_reversed: HttpStatus.CONFLICT,
} as const;
export type ManualJournalErrorCode = keyof typeof MANUAL_JOURNAL_ERROR_CODES;

export class ManualJournalError extends HttpException {
  constructor(
    readonly code: ManualJournalErrorCode,
    message: string,
    readonly details?: Record<string, string>,
  ) {
    super({ code, message, ...(details ? { details } : {}) }, MANUAL_JOURNAL_ERROR_CODES[code]);
  }
}

class NoEligibleApprover extends Error {}

const notFound = (thing: string) =>
  new NotFoundException({ code: 'not_found', message: `${thing} not found` });
const conflict = (code: string, message: string) => new ConflictException({ code, message });
const invalidTransition = (status: string, action: string) =>
  conflict(
    'invalid_transition',
    `A ${status.replaceAll('_', ' ')} manual journal cannot be ${action}`,
  );
const kathmanduMidday = (day: string): Date => new Date(`${day}T12:00:00+05:45`);

@Injectable()
export class GlManualJournalsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlManualJournalsCaller,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly numbering: NumberingService,
    private readonly ledger: LedgerService,
    private readonly periods: PeriodGuard,
  ) {}

  async list(query: ManualJournalListQuery): Promise<{ rows: ManualJournalDto[]; total: number }> {
    const { scope, actor } = this.reader();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const [totalRow] = await tx
          .select({ total: count() })
          .from(manualJournals)
          .where(
            and(
              eq(manualJournals.tenantId, scope.tenantId),
              eq(manualJournals.organizationId, scope.organizationId),
              ...this.listWhere(query),
            ),
          );
        const rows = await tx
          .select()
          .from(manualJournals)
          .where(
            and(
              eq(manualJournals.tenantId, scope.tenantId),
              eq(manualJournals.organizationId, scope.organizationId),
              ...this.listWhere(query),
            ),
          )
          .orderBy(
            desc(manualJournals.accountingDate),
            desc(manualJournals.createdAt),
            desc(manualJournals.id),
          )
          .limit(query.limit)
          .offset(query.offset);
        if (rows.length === 0) return { rows: [], total: totalRow?.total ?? 0 };

        const ids = rows.map((row) => row.id);
        const preparedByIds = [...new Set(rows.map((row) => row.preparedBy))];
        const names = await tx
          .select({ id: users.id, displayName: users.displayName, email: users.email })
          .from(users)
          .where(and(eq(users.tenantId, scope.tenantId), inArray(users.id, preparedByIds)));
        const nameById = new Map(
          names.map((row) => [row.id, row.displayName ?? row.email ?? 'Unknown person']),
        );
        const [books] = await tx
          .select({ currentGeneration: glBooks.currentGeneration })
          .from(glBooks)
          .where(
            and(
              eq(glBooks.tenantId, scope.tenantId),
              eq(glBooks.organizationId, scope.organizationId),
            ),
          );
        const ledgerRows =
          books === undefined
            ? []
            : await tx
                .select({
                  sourceId: journals.sourceId,
                  id: journals.id,
                  revision: journals.revision,
                })
                .from(journals)
                .where(
                  and(
                    eq(journals.tenantId, scope.tenantId),
                    eq(journals.organizationId, scope.organizationId),
                    eq(journals.sourceType, 'manual_journal'),
                    inArray(journals.sourceId, ids),
                    eq(journals.generation, books.currentGeneration),
                  ),
                )
                .orderBy(desc(journals.revision));
        const journalIdBySource = new Map<string, string>();
        for (const row of ledgerRows) {
          if (!journalIdBySource.has(row.sourceId)) journalIdBySource.set(row.sourceId, row.id);
        }
        const reversals = await tx
          .select({ originalId: manualJournals.reversesManualJournalId, id: manualJournals.id })
          .from(manualJournals)
          .where(
            and(
              eq(manualJournals.tenantId, scope.tenantId),
              eq(manualJournals.organizationId, scope.organizationId),
              inArray(manualJournals.reversesManualJournalId, ids),
            ),
          );
        const reversedById = new Map(
          reversals.flatMap((row) =>
            row.originalId === null ? [] : [[row.originalId, row.id] as const],
          ),
        );
        return {
          rows: rows.map((row) =>
            manualJournalDto(row, {
              preparedByName: nameById.get(row.preparedBy) ?? 'Unknown person',
              journalId: journalIdBySource.get(row.id) ?? null,
              reversedByManualJournalId: reversedById.get(row.id) ?? null,
            }),
          ),
          total: totalRow?.total ?? 0,
        };
      },
      READ_ONLY,
    );
  }

  async get(id: string): Promise<ManualJournalDetailDto> {
    const { scope, actor } = this.reader();
    return withTx(this.db, scope, actor, (tx) => this.detail(tx, scope, id), READ_ONLY);
  }

  create(body: CreateManualJournalBody, key: string): Promise<ManualJournalDetailDto> {
    return this.command('manual_journal.create', key, null, body, 201, async (tx, scope, actor) => {
      await this.checkLines(tx, scope, body.accountingDate, body.lines);
      const [row] = await tx
        .insert(manualJournals)
        .values({
          ...scope,
          kind: body.kind,
          accountingDate: body.accountingDate,
          memo: body.memo,
          autoReverseOn: body.autoReverseOn ?? null,
          preparedBy: actor.id,
        })
        .returning();
      await this.writeLines(tx, scope, row!.id, body.lines);
      await this.audit.record(tx, {
        action: 'gl.manual_journal.created',
        entityType: 'manual_journals',
        entityId: row!.id,
        after: { kind: body.kind, accountingDate: body.accountingDate, lines: body.lines.length },
      });
      return this.detail(tx, scope, row!.id);
    });
  }

  update(id: string, body: UpdateManualJournalBody, key: string): Promise<ManualJournalDetailDto> {
    return this.command('manual_journal.update', key, id, body, 200, async (tx, scope) => {
      const row = await this.lock(tx, scope, id);
      if (row.version !== body.expectedVersion) {
        throw conflict('conflict', 'This manual journal changed since you opened it');
      }
      if (row.status !== 'draft') throw invalidTransition(row.status, 'changed');
      if (row.reversesManualJournalId !== null) {
        throw conflict(
          'invalid_transition',
          'A reversal cannot be changed; discard it and reverse again',
        );
      }
      const journal = body.journal;
      await this.checkLines(tx, scope, journal.accountingDate, journal.lines);
      await tx
        .update(manualJournals)
        .set({
          kind: journal.kind,
          accountingDate: journal.accountingDate,
          memo: journal.memo,
          autoReverseOn: journal.autoReverseOn ?? null,
          version: row.version + 1,
          updatedAt: new Date(),
        })
        .where(scoped(scope).where(manualJournals, eq(manualJournals.id, id)));
      await this.writeLines(tx, scope, id, journal.lines);
      await this.audit.record(tx, {
        action: 'gl.manual_journal.updated',
        entityType: 'manual_journals',
        entityId: id,
        before: { accountingDate: row.accountingDate, memo: row.memo },
        after: {
          accountingDate: journal.accountingDate,
          memo: journal.memo,
          lines: journal.lines.length,
        },
      });
      return this.detail(tx, scope, id);
    });
  }

  async submit(id: string, body: VersionBody, key: string): Promise<ManualJournalDetailDto> {
    try {
      return await this.command(
        'manual_journal.submit',
        key,
        id,
        body,
        200,
        async (tx, scope, actor) => {
          const row = await this.lock(tx, scope, id);
          if (row.version !== body.expectedVersion) {
            throw conflict('conflict', 'This manual journal changed since you opened it');
          }
          if (row.status !== 'draft') throw invalidTransition(row.status, 'submitted');
          await this.submitRow(tx, scope, actor, row);
          return this.detail(tx, scope, id);
        },
      );
    } catch (error) {
      if (error instanceof NoEligibleApprover) {
        throw new UnprocessableEntityException({
          code: 'NO_ELIGIBLE_APPROVER',
          message: 'This manual journal cannot be submitted: nobody else may approve it',
        });
      }
      throw error;
    }
  }

  discard(id: string, body: VersionBody, key: string): Promise<ManualJournalDetailDto> {
    return this.command('manual_journal.discard', key, id, body, 200, async (tx, scope) => {
      const row = await this.lock(tx, scope, id);
      if (row.version !== body.expectedVersion) {
        throw conflict('conflict', 'This manual journal changed since you opened it');
      }
      if (row.status !== 'draft') throw invalidTransition(row.status, 'discarded');
      await tx
        .update(manualJournals)
        .set({
          status: 'discarded',
          reversesManualJournalId: null,
          version: row.version + 1,
          updatedAt: new Date(),
        })
        .where(scoped(scope).where(manualJournals, eq(manualJournals.id, id)));
      await this.audit.record(tx, {
        action: 'gl.manual_journal.discarded',
        entityType: 'manual_journals',
        entityId: id,
        meta: { reversesManualJournalId: row.reversesManualJournalId },
      });
      return this.detail(tx, scope, id);
    });
  }

  async reverse(
    id: string,
    body: ReverseManualJournalBody,
    key: string,
  ): Promise<ManualJournalDetailDto> {
    try {
      return await this.command(
        'manual_journal.reverse',
        key,
        id,
        body,
        201,
        async (tx, scope, actor) => {
          const original = await this.lock(tx, scope, id);
          if (original.version !== body.expectedVersion) {
            throw conflict('conflict', 'This manual journal changed since you opened it');
          }
          if (original.status === 'reversed') {
            throw new ManualJournalError(
              'manual_journal_already_reversed',
              'This manual journal was already reversed',
            );
          }
          if (original.status !== 'posted') throw invalidTransition(original.status, 'reversed');
          const [existing] = await tx
            .select({ id: manualJournals.id })
            .from(manualJournals)
            .where(
              scoped(scope).where(
                manualJournals,
                eq(manualJournals.reversesManualJournalId, original.id),
              ),
            )
            .limit(1);
          if (existing !== undefined) {
            throw new ManualJournalError(
              'manual_journal_already_reversed',
              'This manual journal was already reversed',
            );
          }
          if (body.accountingDate < original.accountingDate) {
            throw new BadRequestException({
              code: 'bad_request',
              message: 'The reversal cannot be dated before the journal it reverses',
            });
          }
          const originalLines = await tx
            .select()
            .from(manualJournalLines)
            .where(
              scoped(scope).where(manualJournalLines, eq(manualJournalLines.manualJournalId, id)),
            )
            .orderBy(asc(manualJournalLines.lineNo));
          let reversal: ManualJournalRow;
          try {
            const [row] = await tx
              .insert(manualJournals)
              .values({
                ...scope,
                kind: original.kind,
                accountingDate: body.accountingDate,
                memo: reversalMemo(original.number ?? 'Draft', body.reason),
                reversesManualJournalId: original.id,
                autoReverseOn: null,
                preparedBy: actor.id,
              })
              .returning();
            reversal = row!;
          } catch (error) {
            const pg = (error as { cause?: { code?: string; constraint?: string } }).cause;
            if (
              pg?.code === '23505' &&
              pg.constraint === 'manual_journals_tenant_reverses_unique'
            ) {
              throw new ManualJournalError(
                'manual_journal_already_reversed',
                'This manual journal was already reversed',
              );
            }
            throw error;
          }
          const reversalLines = originalLines.map((line) => ({
            glAccountId: line.glAccountId,
            side: swapSide(line.side),
            currency: line.currency,
            amount: line.amount,
            fxRate: line.fxRate,
            ...(line.customerPartyId === null ? {} : { customerPartyId: line.customerPartyId }),
            ...(line.vendorPartyId === null ? {} : { vendorPartyId: line.vendorPartyId }),
            ...(line.projectId === null ? {} : { projectId: line.projectId }),
            ...(line.costCenterId === null ? {} : { costCenterId: line.costCenterId }),
            ...(line.departmentId === null ? {} : { departmentId: line.departmentId }),
            ...(line.memo === null ? {} : { memo: line.memo }),
          })) as ManualJournalLineInput[];
          await this.writeLines(tx, scope, reversal.id, reversalLines);
          await this.audit.record(tx, {
            action: 'gl.manual_journal.reversal_started',
            entityType: 'manual_journals',
            entityId: original.id,
            meta: { reversalId: reversal.id, reason: body.reason },
          });
          await this.submitRow(tx, scope, actor, reversal);
          return this.detail(tx, scope, reversal.id);
        },
      );
    } catch (error) {
      if (error instanceof NoEligibleApprover) {
        throw new UnprocessableEntityException({
          code: 'NO_ELIGIBLE_APPROVER',
          message: 'This manual journal cannot be submitted: nobody else may approve it',
        });
      }
      const pg = (error as { cause?: { code?: string; constraint?: string } }).cause;
      if (pg?.code === '23505' && pg.constraint === 'manual_journals_tenant_reverses_unique') {
        throw new ManualJournalError(
          'manual_journal_already_reversed',
          'This manual journal was already reversed',
        );
      }
      throw error;
    }
  }

  async decide(
    tx: DbTransaction,
    id: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    const { scope, actorId, actorKind } = await readTxContext(tx);
    const actor: Actor = {
      kind: actorKind as Actor['kind'],
      id: actorId,
      correlationId: randomUUID(),
    };
    let row: ManualJournalRow;
    try {
      row = await this.lock(tx, scope, id);
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw conflict('not_found', 'The manual journal was not found');
      }
      throw error;
    }
    if (outcome === 'approved' && row.status === 'posted') return;
    if (row.status !== 'pending_approval') {
      throw conflict('invalid_transition', 'The manual journal is not waiting for a decision');
    }

    const now = new Date();
    if (outcome === 'approved') {
      await this.assertPeriodOpen(tx, scope, actor, row.accountingDate, row.kind);
      const lines = await tx
        .select()
        .from(manualJournalLines)
        .where(scoped(scope).where(manualJournalLines, eq(manualJournalLines.manualJournalId, id)))
        .orderBy(asc(manualJournalLines.lineNo));
      await this.ledger.recordPosting(
        tx,
        scope,
        actor,
        manualJournalPostingEvent(row, lines),
        row.kind === 'opening' ? { opening: true } : undefined,
      );
      await tx
        .update(manualJournals)
        .set({ status: 'posted', postedAt: now, version: row.version + 1, updatedAt: now })
        .where(
          scoped(scope).where(
            manualJournals,
            and(eq(manualJournals.id, row.id), eq(manualJournals.status, 'pending_approval')),
          ),
        );
      if (row.reversesManualJournalId !== null) {
        const updated = await tx
          .update(manualJournals)
          .set({ status: 'reversed', version: sql`${manualJournals.version} + 1`, updatedAt: now })
          .where(
            scoped(scope).where(
              manualJournals,
              and(
                eq(manualJournals.id, row.reversesManualJournalId),
                eq(manualJournals.status, 'posted'),
              ),
            ),
          )
          .returning({ id: manualJournals.id });
        if (updated.length === 0) {
          throw conflict('invalid_transition', 'The journal this reverses is no longer posted');
        }
      }
      await this.audit.record(tx, {
        action: 'gl.manual_journal.posted',
        entityType: 'manual_journals',
        entityId: row.id,
        after: { status: 'posted', number: row.number, totalNpr: row.totalNpr },
      });
      return;
    }

    if (outcome === 'returned') {
      await tx
        .update(manualJournals)
        .set({
          status: 'draft',
          approvalRequestId: null,
          version: row.version + 1,
          updatedAt: now,
        })
        .where(scoped(scope).where(manualJournals, eq(manualJournals.id, row.id)));
      await this.audit.record(tx, {
        action: 'gl.manual_journal.rejected',
        entityType: 'manual_journals',
        entityId: row.id,
        after: { status: 'draft', outcome: 'returned' },
      });
      return;
    }

    await tx
      .update(manualJournals)
      .set({
        status: 'rejected',
        reversesManualJournalId: null,
        version: row.version + 1,
        updatedAt: now,
      })
      .where(scoped(scope).where(manualJournals, eq(manualJournals.id, row.id)));
    await this.audit.record(tx, {
      action: 'gl.manual_journal.rejected',
      entityType: 'manual_journals',
      entityId: row.id,
      after: { status: 'rejected', outcome: 'rejected' },
      meta: { reversesManualJournalId: row.reversesManualJournalId },
    });
  }

  async pendingInPeriod(
    tx: DbTransaction,
    scope: TxScope,
    from: string,
    to: string,
  ): Promise<number> {
    const [row] = await tx
      .select({ total: count() })
      .from(manualJournals)
      .where(
        scoped(scope).where(
          manualJournals,
          and(
            eq(manualJournals.status, 'pending_approval'),
            gte(manualJournals.accountingDate, from),
            lte(manualJournals.accountingDate, to),
          ),
        ),
      );
    return row?.total ?? 0;
  }

  async detail(q: Db | DbTransaction, scope: TxScope, id: string): Promise<ManualJournalDetailDto> {
    const [row] = await q
      .select()
      .from(manualJournals)
      .where(scoped(scope).where(manualJournals, eq(manualJournals.id, id)))
      .limit(1);
    if (row === undefined) throw notFound('Manual journal');

    const lineRows = await q
      .select({
        line: manualJournalLines,
        account: { id: glAccounts.id, code: glAccounts.code, name: glAccounts.name },
        partyName: parties.name,
      })
      .from(manualJournalLines)
      .innerJoin(
        glAccounts,
        and(
          eq(glAccounts.tenantId, manualJournalLines.tenantId),
          eq(glAccounts.organizationId, manualJournalLines.organizationId),
          eq(glAccounts.id, manualJournalLines.glAccountId),
        ),
      )
      .leftJoin(
        parties,
        and(
          eq(parties.tenantId, manualJournalLines.tenantId),
          or(
            eq(parties.id, manualJournalLines.customerPartyId),
            eq(parties.id, manualJournalLines.vendorPartyId),
          ),
        ),
      )
      .where(scoped(scope).where(manualJournalLines, eq(manualJournalLines.manualJournalId, id)))
      .orderBy(asc(manualJournalLines.lineNo));
    const attachmentRows = await q
      .select({ id: documents.id })
      .from(documents)
      .where(
        scoped(scope).where(
          documents,
          and(
            eq(documents.ownerType, 'manual_journal'),
            eq(documents.ownerId, id),
            isNull(documents.removedAt),
          ),
        ),
      )
      .orderBy(asc(documents.createdAt));
    const [books] = await q
      .select({ currentGeneration: glBooks.currentGeneration })
      .from(glBooks)
      .where(
        and(eq(glBooks.tenantId, scope.tenantId), eq(glBooks.organizationId, scope.organizationId)),
      );
    let journalId: string | null = null;
    if (books !== undefined) {
      const [journal] = await q
        .select({ id: journals.id })
        .from(journals)
        .where(
          and(
            eq(journals.tenantId, scope.tenantId),
            eq(journals.organizationId, scope.organizationId),
            eq(journals.sourceType, 'manual_journal'),
            eq(journals.sourceId, id),
            eq(journals.generation, books.currentGeneration),
          ),
        )
        .orderBy(desc(journals.revision))
        .limit(1);
      journalId = journal?.id ?? null;
    }
    const [reversedBy] = await q
      .select({ id: manualJournals.id })
      .from(manualJournals)
      .where(scoped(scope).where(manualJournals, eq(manualJournals.reversesManualJournalId, id)))
      .limit(1);
    const [preparedBy] = await q
      .select({ displayName: users.displayName, email: users.email })
      .from(users)
      .where(and(eq(users.tenantId, scope.tenantId), eq(users.id, row.preparedBy)))
      .limit(1);
    const mappedLines = lineRows.map(({ line, account, partyName }) =>
      manualJournalLineDto(line, { account, partyName }),
    );
    const totals = sidesTotal(lineRows.map(({ line }) => line));
    const dto = {
      ...manualJournalDto(row, {
        preparedByName: preparedBy?.displayName ?? preparedBy?.email ?? 'Unknown person',
        journalId,
        reversedByManualJournalId: reversedBy?.id ?? null,
      }),
      lines: mappedLines,
      attachmentDocumentIds: attachmentRows.map((document) => document.id),
      totalDebitNpr: totals.debitNpr,
      totalCreditNpr: totals.creditNpr,
    };
    return ManualJournalDetailDtoSchema.parse(dto);
  }

  private listWhere(query: ManualJournalListQuery) {
    return [
      ...(query.status === undefined ? [] : [eq(manualJournals.status, query.status)]),
      ...(query.kind === undefined ? [] : [eq(manualJournals.kind, query.kind)]),
      ...(query.from === undefined ? [] : [gte(manualJournals.accountingDate, query.from)]),
      ...(query.to === undefined ? [] : [lte(manualJournals.accountingDate, query.to)]),
    ];
  }

  private reader(): { scope: TxScope; actor: Actor } {
    const { principal, scope, actor } = this.caller.current();
    if (principal.orgKind !== 'staff' || principal.status !== 'active') {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: principal.status === 'active' ? 'no_permission' : 'inactive_user',
      });
    }
    if (
      !can(principal, 'gl.journal.read').allowed &&
      !can(principal, 'gl.journal.prepare').allowed
    ) {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: 'no_permission',
      });
    }
    return { scope, actor };
  }

  private command<T>(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: (tx: DbTransaction, scope: TxScope, actor: Actor) => Promise<T>,
  ): Promise<T> {
    const { scope, actor } = this.caller.current();
    if (actor.kind !== 'user') {
      throw new ForbiddenException({
        code: 'forbidden',
        message: 'Forbidden',
        reason: 'no_permission',
      });
    }
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx, scope, actor) }),
      );
      return done.response;
    });
  }

  private async checkLines(
    tx: DbTransaction,
    scope: TxScope,
    accountingDate: string,
    lines: readonly ManualJournalLineInput[],
  ): Promise<void> {
    const accountIds = [...new Set(lines.map((line) => line.glAccountId))];
    const accounts = await tx
      .select()
      .from(glAccounts)
      .where(scoped(scope).where(glAccounts, inArray(glAccounts.id, accountIds)));
    const accountById = new Map(accounts.map((account) => [account.id, account]));
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!;
      const account = accountById.get(line.glAccountId);
      if (
        account === undefined ||
        !account.isPostable ||
        account.status !== 'active' ||
        account.effectiveFrom > accountingDate ||
        (account.effectiveTo !== null && accountingDate >= account.effectiveTo)
      ) {
        throw new ManualJournalError(
          'manual_journal_account_invalid',
          'Choose an active account that takes postings',
          { line: String(index + 1) },
        );
      }
    }

    const customers = [
      ...new Set(lines.flatMap((line) => (line.customerPartyId ? [line.customerPartyId] : []))),
    ];
    if (customers.length > 0) {
      const found = await tx
        .select({ id: parties.id })
        .from(parties)
        .where(
          and(
            eq(parties.tenantId, scope.tenantId),
            eq(parties.kind, 'customer'),
            inArray(parties.id, customers),
          ),
        );
      const ids = new Set(found.map((party) => party.id));
      const missing = customers.find((partyId) => !ids.has(partyId));
      if (missing !== undefined) throw notFound('Customer');
    }
    const vendors = [
      ...new Set(lines.flatMap((line) => (line.vendorPartyId ? [line.vendorPartyId] : []))),
    ];
    if (vendors.length > 0) {
      const found = await tx
        .select({ id: parties.id })
        .from(parties)
        .where(
          and(
            eq(parties.tenantId, scope.tenantId),
            eq(parties.kind, 'vendor'),
            inArray(parties.id, vendors),
          ),
        );
      const ids = new Set(found.map((party) => party.id));
      const missing = vendors.find((partyId) => !ids.has(partyId));
      if (missing !== undefined) throw notFound('Vendor');
    }

    const projectsIds = [
      ...new Set(lines.flatMap((line) => (line.projectId ? [line.projectId] : []))),
    ];
    if (projectsIds.length > 0) {
      const found = await tx
        .select({ id: projects.id })
        .from(projects)
        .where(scoped(scope).where(projects, inArray(projects.id, projectsIds)));
      if (found.length !== projectsIds.length) throw notFound('Project');
    }
    const costCenterIds = [
      ...new Set(lines.flatMap((line) => (line.costCenterId ? [line.costCenterId] : []))),
    ];
    if (costCenterIds.length > 0) {
      const found = await tx
        .select({ id: costCenters.id })
        .from(costCenters)
        .where(scoped(scope).where(costCenters, inArray(costCenters.id, costCenterIds)));
      if (found.length !== costCenterIds.length) throw notFound('Cost centre');
    }
    const departmentIds = [
      ...new Set(lines.flatMap((line) => (line.departmentId ? [line.departmentId] : []))),
    ];
    if (departmentIds.length > 0) {
      const found = await tx
        .select({ id: departments.id })
        .from(departments)
        .where(scoped(scope).where(departments, inArray(departments.id, departmentIds)));
      if (found.length !== departmentIds.length) throw notFound('Department');
    }
  }

  private async writeLines(
    tx: DbTransaction,
    scope: TxScope,
    journalId: string,
    lines: readonly ManualJournalLineInput[],
  ): Promise<void> {
    await tx
      .delete(manualJournalLines)
      .where(
        scoped(scope).where(manualJournalLines, eq(manualJournalLines.manualJournalId, journalId)),
      );
    try {
      await tx.insert(manualJournalLines).values(
        lines.map((line, index) => ({
          ...scope,
          manualJournalId: journalId,
          lineNo: index + 1,
          glAccountId: line.glAccountId,
          side: line.side,
          currency: line.currency,
          amount: line.amount,
          fxRate: line.fxRate,
          amountNpr: moneyToString(toNpr(parseMoney(line.amount), line.currency, line.fxRate)),
          customerPartyId: line.customerPartyId ?? null,
          vendorPartyId: line.vendorPartyId ?? null,
          projectId: line.projectId ?? null,
          costCenterId: line.costCenterId ?? null,
          departmentId: line.departmentId ?? null,
          memo: line.memo?.trim() || null,
        })),
      );
    } catch (error) {
      if (error instanceof RangeError) {
        throw new BadRequestException({
          code: 'bad_request',
          message: 'An NPR line has the rate 1',
        });
      }
      throw error;
    }
  }

  private async lock(tx: DbTransaction, scope: TxScope, id: string): Promise<ManualJournalRow> {
    const [row] = await tx
      .select()
      .from(manualJournals)
      .where(scoped(scope).where(manualJournals, eq(manualJournals.id, id)))
      .for('update');
    if (row === undefined) throw notFound('Manual journal');
    return row;
  }

  private async assertPeriodOpen(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    accountingDate: string,
    kind: ManualJournalRow['kind'],
  ): Promise<void> {
    const decision = await this.periods.resolve(
      tx,
      scope,
      actor,
      accountingDate,
      kind === 'opening' ? { opening: true } : undefined,
    );
    if (!decision.moved) return;
    const [period] = await tx
      .select({ name: fiscalPeriods.name })
      .from(fiscalPeriods)
      .where(
        scoped(scope).where(
          fiscalPeriods,
          and(
            lte(fiscalPeriods.startDate, accountingDate),
            gte(fiscalPeriods.endDate, accountingDate),
          ),
        ),
      )
      .limit(1);
    const periodName = period?.name ?? accountingDate;
    throw new LedgerError('PERIOD_CLOSED', `${periodName} is closed`, {
      periodName,
      accountingDate,
    });
  }

  private async holdsFounder(tx: DbTransaction, scope: TxScope, userId: string): Promise<boolean> {
    const probe = WorkflowSpecSchema.parse({
      documentType: GL_MANUAL_JOURNAL_DOCUMENT_TYPE,
      steps: [{ id: 'probe', kind: 'role', role: 'founder', reason: 'role lookup' }],
    });
    const data = await this.approvals.loadDirectory(tx, scope, probe);
    return (data.roleMembers.get('founder') ?? []).includes(userId);
  }

  private async submitRow(
    tx: DbTransaction,
    scope: TxScope,
    actor: Actor,
    row: ManualJournalRow,
  ): Promise<void> {
    const lineRows = await tx
      .select()
      .from(manualJournalLines)
      .where(
        scoped(scope).where(manualJournalLines, eq(manualJournalLines.manualJournalId, row.id)),
      )
      .orderBy(asc(manualJournalLines.lineNo));
    const lines = lineRows.map((line) => ({
      glAccountId: line.glAccountId,
      side: line.side,
      currency: line.currency,
      amount: line.amount,
      fxRate: line.fxRate,
      ...(line.customerPartyId === null ? {} : { customerPartyId: line.customerPartyId }),
      ...(line.vendorPartyId === null ? {} : { vendorPartyId: line.vendorPartyId }),
      ...(line.projectId === null ? {} : { projectId: line.projectId }),
      ...(line.costCenterId === null ? {} : { costCenterId: line.costCenterId }),
      ...(line.departmentId === null ? {} : { departmentId: line.departmentId }),
      ...(line.memo === null ? {} : { memo: line.memo }),
    })) as ManualJournalLineInput[];
    await this.checkLines(tx, scope, row.accountingDate, lines);

    const accountIds = [...new Set(lineRows.map((line) => line.glAccountId))];
    const accounts = await tx
      .select({ id: glAccounts.id, isControl: glAccounts.isControl })
      .from(glAccounts)
      .where(scoped(scope).where(glAccounts, inArray(glAccounts.id, accountIds)));
    const accountById = new Map(accounts.map((account) => [account.id, account]));
    const missingParty = lineRows.find(
      (line) =>
        accountById.get(line.glAccountId)?.isControl === true &&
        line.customerPartyId === null &&
        line.vendorPartyId === null,
    );
    if (missingParty !== undefined) {
      throw new ManualJournalError(
        'manual_journal_control_account',
        'A line on a control account needs its customer or vendor',
        { line: String(missingParty.lineNo) },
      );
    }
    const totals = sidesTotal(lineRows);
    if (!new Dec(totals.debitNpr).eq(new Dec(totals.creditNpr))) {
      throw new ManualJournalError(
        'manual_journal_unbalanced',
        'Debits and credits must be equal',
        {
          debitNpr: totals.debitNpr,
          creditNpr: totals.creditNpr,
        },
      );
    }
    const [books] = await tx
      .select({ state: glBooks.state })
      .from(glBooks)
      .where(
        and(eq(glBooks.tenantId, scope.tenantId), eq(glBooks.organizationId, scope.organizationId)),
      );
    if (books === undefined || books.state === 'setup') {
      throw new GlBooksError('books_not_started', 'The books have not been started yet');
    }
    await this.assertPeriodOpen(tx, scope, actor, row.accountingDate, row.kind);

    const numberParts =
      row.number === null
        ? await this.numbering.issue(tx, 'MJ', kathmanduMidday(row.accountingDate))
        : { number: row.number, seq: row.seq!, fiscalYear: row.fiscalYear! };
    const requesterIsFounder = await this.holdsFounder(tx, scope, row.preparedBy);
    const facts = manualJournalFactsOf({
      amountNpr: totals.debitNpr,
      kind: row.kind,
      requesterIsFounder,
    });
    const approvalLines = await this.snapshotLines(tx, scope, row.id);
    const approval = await this.approvals.submit(tx, {
      documentType: GL_MANUAL_JOURNAL_DOCUMENT_TYPE,
      documentId: row.id,
      documentNumber: numberParts.number,
      title: `Manual journal ${numberParts.number} NPR ${totals.debitNpr}`,
      snapshot: manualJournalSnapshot(row, numberParts.number, approvalLines),
      facts,
      requesterUserId: row.preparedBy,
      submittedByUserId: actor.id,
      sodUserIds: [...new Set([row.preparedBy, actor.id])],
    });
    if (approval.status === 'blocked') throw new NoEligibleApprover();

    const now = new Date();
    await tx
      .update(manualJournals)
      .set({
        status: 'pending_approval',
        number: numberParts.number,
        seq: numberParts.seq,
        fiscalYear: numberParts.fiscalYear,
        totalNpr: totals.debitNpr,
        submittedAt: now,
        approvalRequestId: approval.requestId,
        version: row.version + 1,
        updatedAt: now,
      })
      .where(scoped(scope).where(manualJournals, eq(manualJournals.id, row.id)));
    await this.audit.record(tx, {
      action: 'gl.manual_journal.submitted',
      entityType: 'manual_journals',
      entityId: row.id,
      before: { status: 'draft' },
      after: {
        status: 'pending_approval',
        number: numberParts.number,
        approvalRequestId: approval.requestId,
        ...facts,
      },
    });
  }

  private async snapshotLines(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<
    (ManualJournalLineRow & {
      accountCode: string;
      accountName: string;
      partyName: string | null;
    })[]
  > {
    const rows = await tx
      .select({
        line: manualJournalLines,
        accountCode: glAccounts.code,
        accountName: glAccounts.name,
        partyName: parties.name,
      })
      .from(manualJournalLines)
      .innerJoin(
        glAccounts,
        and(
          eq(glAccounts.tenantId, manualJournalLines.tenantId),
          eq(glAccounts.organizationId, manualJournalLines.organizationId),
          eq(glAccounts.id, manualJournalLines.glAccountId),
        ),
      )
      .leftJoin(
        parties,
        and(
          eq(parties.tenantId, manualJournalLines.tenantId),
          or(
            eq(parties.id, manualJournalLines.customerPartyId),
            eq(parties.id, manualJournalLines.vendorPartyId),
          ),
        ),
      )
      .where(scoped(scope).where(manualJournalLines, eq(manualJournalLines.manualJournalId, id)))
      .orderBy(asc(manualJournalLines.lineNo));
    return rows.map(({ line, ...extra }) => ({ ...line, ...extra }));
  }
}
