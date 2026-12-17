import {
  type CloseCheckResult,
  type CreateFxRevaluationBody,
  type FxRevaluationListQuery,
  type FxRevaluationRunDetailDto,
  type FxRevaluationRunDto,
  PEGGED_CURRENCIES,
  type Permission,
  type VersionBody,
} from '@bos/contracts';
import {
  adviserSignoffs,
  companyBankAccounts,
  fiscalPeriods,
  fxRates,
  fxRevaluationLines,
  fxRevaluationRuns,
  glAccountLinks,
  journalLines,
  openItemAllocations,
  openItemBalances,
  openItems,
  parties,
  postingEvents,
  scoped,
  FX_REVALUATION_CURRENCIES,
} from '@bos/db';
import { Dec, moneyToString } from '@bos/money-rules';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { can } from '../../platform/authz/can';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { withIdempotency } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type Actor, type TxScope } from '../../platform/db/tx';
import { readTxContext } from '../../platform/documents/tx-context';
import { readSetting } from '../../platform/settings/settings.service';
import { shiftDay } from '../../platform/settings/money.service';
import { kathmanduDay } from '../invoices/invoice-support';
import { ApprovalsService } from '../approvals/requests.service';
import { LedgerService } from '../ledger/ledger.service';
import { FX_REVALUATION_DOCUMENT_TYPE } from './fx-rules';
import { FxCaller } from './fx.caller';
import { FxError } from './fx.errors';
import {
  bankBalance,
  componentOf,
  pickRate,
  openItemThrough,
  revalue,
  revaluationTotals,
  type RevaluationAllocationTake,
  type RevaluationSide,
} from './fx-revaluation';
import { GlPosterService } from '../gl/engine/gl-poster.service';
import { readBooks } from '../gl/engine/journal-builder';
import { AllocationPostingLoader } from '../gl/loaders/allocation.loader';

type NewLine = {
  openItemId: string | null;
  bankAccountId: string | null;
  side: RevaluationSide;
  currency: 'INR' | 'USD';
  openAmount: string;
  carryingNpr: string;
  revaluedNpr: string;
  differenceNpr: string;
};

const forbidden = (reason: 'no_permission' | 'inactive_user') =>
  new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason });
const notFound = (what: string) =>
  new NotFoundException({ code: 'not_found', message: `${what} not found` });
const invalid = (message: string, details?: Record<string, string | number>) =>
  new ConflictException({ code: 'invalid_transition', message, ...(details ? { details } : {}) });
const conflict = (message: string) => new ConflictException({ code: 'conflict', message });
const noApprover = (reason: string) =>
  new UnprocessableEntityException({
    code: 'NO_ELIGIBLE_APPROVER',
    message: `This revaluation cannot be submitted: ${reason}`,
  });

class NoEligibleApprover extends Error {
  constructor(readonly reason: string) {
    super('no eligible approver');
  }
}

function isConstraint(error: unknown, constraint: string): boolean {
  const e = error as {
    code?: unknown;
    constraint?: unknown;
    cause?: { code?: unknown; constraint?: unknown };
  };
  return (
    (e?.code === '23505' && e.constraint === constraint) ||
    (e?.cause?.code === '23505' && e.cause.constraint === constraint)
  );
}

@Injectable()
export class FxRevaluationsService {
  private readonly allocationLoader = new AllocationPostingLoader();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: FxCaller,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly ledger: LedgerService,
    private readonly poster: GlPosterService,
  ) {}

  private assertAny(actions: readonly Permission[]): { scope: TxScope; actor: Actor } {
    const { scope, actor, principal } = this.caller.current();
    if (principal.orgKind !== 'staff') throw forbidden('no_permission');
    if (principal.status !== 'active') throw forbidden('inactive_user');
    const decisions = actions.map((action) => can(principal, action));
    if (!decisions.some((decision) => decision.allowed)) {
      throw forbidden(
        decisions.some((decision) => !decision.allowed && decision.reason === 'inactive_user')
          ? 'inactive_user'
          : 'no_permission',
      );
    }
    return { scope, actor };
  }

  async list(
    query: FxRevaluationListQuery,
  ): Promise<{ items: FxRevaluationRunDto[]; total: number }> {
    const { scope, actor } = this.assertAny(['fx.revalue', 'gl.report.read']);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const where = scoped(scope).where(fxRevaluationRuns);
        const rows = await tx
          .select({ run: fxRevaluationRuns, periodName: fiscalPeriods.name })
          .from(fxRevaluationRuns)
          .innerJoin(
            fiscalPeriods,
            and(
              eq(fiscalPeriods.tenantId, fxRevaluationRuns.tenantId),
              eq(fiscalPeriods.organizationId, fxRevaluationRuns.organizationId),
              eq(fiscalPeriods.id, fxRevaluationRuns.fiscalPeriodId),
            ),
          )
          .where(where)
          .orderBy(desc(fiscalPeriods.startDate), desc(fxRevaluationRuns.createdAt))
          .limit(query.limit)
          .offset(query.offset);
        const [count] = await tx
          .select({ total: sql<number>`count(*)::int` })
          .from(fxRevaluationRuns)
          .where(where);
        return {
          items: rows.map(({ run, periodName }) => this.runDto(run, periodName)),
          total: count?.total ?? 0,
        };
      },
      READ_ONLY,
    );
  }

  async detail(id: string): Promise<FxRevaluationRunDetailDto> {
    const { scope, actor } = this.assertAny(['fx.revalue', 'gl.report.read']);
    return withTx(this.db, scope, actor, (tx) => this.detailInTx(tx, scope, id), READ_ONLY);
  }

  create(body: CreateFxRevaluationBody, key: string): Promise<FxRevaluationRunDetailDto> {
    return this.command('fx_revaluation.create', key, null, body, 201, async (tx, scope, actor) => {
      const period = await this.period(tx, scope, body.fiscalPeriodId);
      this.assertPeriodOpen(period);
      if (period.endDate > kathmanduDay(new Date())) {
        throw new BadRequestException({
          code: 'bad_request',
          message: 'This period has not ended yet',
        });
      }
      const next = await this.nextPeriod(tx, scope, period.endDate);
      if (!next)
        throw invalid(
          'Create the next fiscal year first: the revaluation reverses on its first day',
        );
      const [existing] = await tx
        .select({ id: fxRevaluationRuns.id })
        .from(fxRevaluationRuns)
        .where(
          scoped(scope).where(fxRevaluationRuns, eq(fxRevaluationRuns.fiscalPeriodId, period.id)),
        )
        .limit(1);
      if (existing)
        throw new FxError('FX_REVALUATION_EXISTS', 'A revaluation for this date already exists');

      const computed = await this.computeLines(tx, scope, period.endDate);
      const totals = revaluationTotals(computed.lines);
      const [run] = await tx
        .insert(fxRevaluationRuns)
        .values({
          ...scope,
          fiscalPeriodId: period.id,
          asOfDate: period.endDate,
          rates: computed.rates,
          status: 'draft',
          preparedBy: actor.id,
          totalGainNpr: totals.gainNpr,
          totalLossNpr: totals.lossNpr,
        })
        .returning();
      if (!run) throw new Error('FX revaluation insert returned no row');
      await this.insertLines(tx, scope, run.id, computed.lines);
      await this.audit.record(tx, {
        action: 'fx.revaluation.created',
        entityType: 'fx_revaluation_run',
        entityId: run.id,
        meta: {
          periodId: period.id,
          totalGainNpr: totals.gainNpr,
          totalLossNpr: totals.lossNpr,
          lineCount: computed.lines.length,
        },
      });
      return this.detailInTx(tx, scope, run.id);
    });
  }

  submit(id: string, body: VersionBody, key: string): Promise<FxRevaluationRunDetailDto> {
    return this.command('fx_revaluation.submit', key, id, body, 200, async (tx, scope, actor) => {
      const run = await this.lockRun(tx, scope, id);
      if (run.version !== body.expectedVersion)
        throw conflict('The record changed since you opened it');
      if (run.status !== 'draft') throw invalid('Only a draft revaluation can be submitted');
      const period = await this.period(tx, scope, run.fiscalPeriodId);
      this.assertPeriodOpen(period);
      const books = await readBooks(tx, scope);
      if (books.state === 'live') {
        const [signoff] = await tx
          .select({ id: adviserSignoffs.id })
          .from(adviserSignoffs)
          .where(scoped(scope).where(adviserSignoffs, eq(adviserSignoffs.area, 'fx')))
          .limit(1);
        if (!signoff) {
          throw invalid(
            'Currency revaluation is not signed off by an accountant yet, so it runs only while the books are in trial',
          );
        }
      }

      await tx
        .delete(fxRevaluationLines)
        .where(scoped(scope).where(fxRevaluationLines, eq(fxRevaluationLines.runId, run.id)));
      const computed = await this.computeLines(tx, scope, run.asOfDate);
      const totals = revaluationTotals(computed.lines);
      await this.insertLines(tx, scope, run.id, computed.lines);
      const approval = await this.approvals.submit(tx, {
        documentType: FX_REVALUATION_DOCUMENT_TYPE,
        documentId: run.id,
        documentNumber: period.name,
        title: `Currency revaluation ${period.name}`,
        snapshot: {
          periodName: period.name,
          asOfDate: run.asOfDate,
          rates: computed.rates,
          totalGainNpr: totals.gainNpr,
          totalLossNpr: totals.lossNpr,
          lineCount: computed.lines.length,
        },
        facts: { amountNpr: moneyToString(new Dec(totals.gainNpr).plus(new Dec(totals.lossNpr))) },
        requesterUserId: run.preparedBy,
        submittedByUserId: actor.id,
        sodUserIds: [...new Set([run.preparedBy, actor.id])],
      });
      if (approval.status === 'blocked') throw new NoEligibleApprover('No eligible approver');
      await tx
        .update(fxRevaluationRuns)
        .set({
          status: 'pending_approval',
          approvalRequestId: approval.requestId,
          rates: computed.rates,
          totalGainNpr: totals.gainNpr,
          totalLossNpr: totals.lossNpr,
          version: sql`${fxRevaluationRuns.version} + 1`,
          updatedAt: new Date(),
        })
        .where(scoped(scope).where(fxRevaluationRuns, eq(fxRevaluationRuns.id, run.id)));
      await this.audit.record(tx, {
        action: 'fx.revaluation.submitted',
        entityType: 'fx_revaluation_run',
        entityId: run.id,
        meta: {
          requestId: approval.requestId,
          totalGainNpr: totals.gainNpr,
          totalLossNpr: totals.lossNpr,
        },
      });
      return this.detailInTx(tx, scope, run.id);
    });
  }

  async decide(
    tx: DbTransaction,
    runId: string,
    outcome: 'approved' | 'returned' | 'rejected',
  ): Promise<void> {
    const ctx = await readTxContext(tx);
    const scope = ctx.scope;
    const actor: Actor = {
      kind: ctx.actorKind as Actor['kind'],
      id: ctx.actorId,
      correlationId: `fx_revaluation_run:${runId}`,
    };
    const run = await this.lockRun(tx, scope, runId);
    if (run.status === 'reversed' && outcome === 'approved') return;
    if (run.status !== 'pending_approval')
      throw invalid('The revaluation is not waiting for a decision');
    if (outcome !== 'approved') {
      await tx
        .update(fxRevaluationRuns)
        .set({
          status: 'draft',
          version: sql`${fxRevaluationRuns.version} + 1`,
          updatedAt: new Date(),
        })
        .where(scoped(scope).where(fxRevaluationRuns, eq(fxRevaluationRuns.id, run.id)));
      return;
    }

    const period = await this.period(tx, scope, run.fiscalPeriodId);
    const next = await this.nextPeriod(tx, scope, period.endDate);
    if (!next)
      throw invalid('Create the next fiscal year first: the revaluation reverses on its first day');
    const detail = await this.detailInTx(tx, scope, run.id);
    const components = detail.lines.flatMap((line) => {
      const component = componentOf(line.side, line.differenceNpr);
      return component === null
        ? []
        : [
            {
              key: component.key,
              amount: component.amount,
              amountNpr: component.amount,
              ...(line.bankAccountId === null
                ? {}
                : {
                    link: {
                      ownerType: 'company_bank_account' as const,
                      ownerId: line.bankAccountId,
                    },
                  }),
              ...(line.openItemId === null ? {} : { dims: { openItemId: line.openItemId } }),
              memo: `Revaluation ${period.name}`,
            },
          ];
    });
    if (components.length > 0) {
      const posted = await this.ledger.recordPosting(tx, scope, actor, {
        eventType: 'finance.fx_revaluation.posted',
        sourceType: 'fx_revaluation_run',
        sourceId: run.id,
        accountingDate: run.asOfDate,
        documentDate: run.asOfDate,
        documentNumber: period.name,
        currency: 'NPR',
        fxRate: '1',
        components,
      });
      if (posted.accountingDate !== run.asOfDate) {
        throw invalid(
          `The revaluation must post on ${run.asOfDate}, but you cannot post into ${period.name}`,
        );
      }
      await this.ledger.recordPosting(tx, scope, actor, {
        eventType: 'finance.fx_revaluation.reversed',
        sourceType: 'fx_revaluation_run',
        sourceId: run.id,
        accountingDate: next.startDate,
        documentDate: next.startDate,
        documentNumber: period.name,
        currency: 'NPR',
        fxRate: '1',
        components: [],
        reverses: {
          sourceType: 'fx_revaluation_run',
          sourceId: run.id,
          eventType: 'finance.fx_revaluation.posted',
        },
      });
    }
    const now = new Date();
    await tx
      .update(fxRevaluationRuns)
      .set({
        status: 'reversed',
        postedAt: now,
        reversedAt: now,
        version: sql`${fxRevaluationRuns.version} + 1`,
        updatedAt: now,
      })
      .where(scoped(scope).where(fxRevaluationRuns, eq(fxRevaluationRuns.id, run.id)));
    await this.audit.record(tx, {
      action: 'fx.revaluation.posted',
      entityType: 'fx_revaluation_run',
      entityId: run.id,
      meta: { components: components.length, reversesOn: next.startDate },
    });
  }

  async closeCheck(
    tx: DbTransaction,
    scope: TxScope,
    periodInput: { id: string; startDate: string; endDate: string },
  ): Promise<CloseCheckResult> {
    const [run] = await tx
      .select({ id: fxRevaluationRuns.id })
      .from(fxRevaluationRuns)
      .where(
        scoped(scope).where(
          fxRevaluationRuns,
          and(
            eq(fxRevaluationRuns.fiscalPeriodId, periodInput.id),
            inArray(fxRevaluationRuns.status, ['posted', 'reversed']),
          ),
        ),
      )
      .limit(1);
    if (run) return { ok: true, blockers: 0, detail: 'Revaluation posted' };

    const foreign = FX_REVALUATION_CURRENCIES.filter(
      (currency) => !PEGGED_CURRENCIES.includes(currency as (typeof PEGGED_CURRENCIES)[number]),
    );
    const foreignItem = await tx
      .select({ id: openItemBalances.openItemId })
      .from(openItemBalances)
      .where(
        and(
          eq(openItemBalances.tenantId, scope.tenantId),
          eq(openItemBalances.organizationId, scope.organizationId),
          inArray(openItemBalances.currency, foreign),
          gt(openItemBalances.openAmount, '0'),
          lte(openItemBalances.documentDate, periodInput.endDate),
          or(
            and(eq(openItemBalances.side, 'receivable'), eq(openItemBalances.direction, 'debit')),
            and(eq(openItemBalances.side, 'payable'), eq(openItemBalances.direction, 'credit')),
          ),
        ),
      )
      .limit(1);
    if (foreignItem.length > 0) {
      return {
        ok: false,
        blockers: 1,
        detail: 'The revaluation for this period is not posted',
        link: '/accounting/revaluation',
      };
    }
    const foreignBank = await tx
      .select({ id: companyBankAccounts.id })
      .from(companyBankAccounts)
      .innerJoin(
        glAccountLinks,
        and(
          eq(glAccountLinks.tenantId, companyBankAccounts.tenantId),
          eq(glAccountLinks.organizationId, companyBankAccounts.organizationId),
          eq(glAccountLinks.ownerType, 'company_bank_account'),
          eq(glAccountLinks.ownerId, companyBankAccounts.id),
          eq(glAccountLinks.purpose, 'bank'),
        ),
      )
      .where(
        scoped(scope).where(companyBankAccounts, inArray(companyBankAccounts.currency, foreign)),
      )
      .limit(1);
    if (foreignBank.length > 0) {
      return {
        ok: false,
        blockers: 1,
        detail: 'The revaluation for this period is not posted',
        link: '/accounting/revaluation',
      };
    }
    return { ok: true, blockers: 0, detail: 'No foreign currency balances to revalue' };
  }

  private async computeLines(
    tx: DbTransaction,
    scope: TxScope,
    asOfDate: string,
  ): Promise<{
    rates: { currency: 'INR' | 'USD'; rateNpr: string; fxRateId: string }[];
    lines: NewLine[];
  }> {
    const books = await readBooks(tx, scope);
    const items = await tx
      .select({
        id: openItems.id,
        side: openItems.side,
        currency: openItems.currency,
        amount: openItems.amount,
        amountNpr: openItems.amountNpr,
        fxRate: openItems.fxRate,
        sourceType: openItems.sourceType,
        customerPartyId: openItems.customerPartyId,
        vendorPartyId: openItems.vendorPartyId,
        documentDate: openItems.documentDate,
      })
      .from(openItems)
      .where(
        scoped(scope).where(
          openItems,
          and(
            inArray(openItems.currency, FX_REVALUATION_CURRENCIES),
            lte(openItems.documentDate, asOfDate),
            or(
              and(eq(openItems.side, 'receivable'), eq(openItems.direction, 'debit')),
              and(eq(openItems.side, 'payable'), eq(openItems.direction, 'credit')),
            ),
          ),
        ),
      )
      .orderBy(asc(openItems.id));
    const candidates: Omit<NewLine, 'revaluedNpr' | 'differenceNpr'>[] = [];
    for (const item of items) {
      const open = await this.itemBalanceThrough(tx, scope, item, asOfDate);
      if (open.amount.isZero()) {
        if (!open.npr.isZero())
          throw invalid(`Allocation history for item ${item.id} leaves an unproven NPR remainder`);
        continue;
      }
      if (open.amount.isNegative() || open.npr.isNegative()) {
        throw invalid(`Allocation history for item ${item.id} exceeds its original balance`);
      }
      candidates.push({
        openItemId: item.id,
        bankAccountId: null,
        side: item.side,
        currency: item.currency as 'INR' | 'USD',
        openAmount: moneyToString(open.amount),
        carryingNpr: moneyToString(open.npr),
      });
    }

    if (books.state !== 'setup') {
      const accounts = await tx
        .select({ id: companyBankAccounts.id, currency: companyBankAccounts.currency })
        .from(companyBankAccounts)
        .where(
          scoped(scope).where(
            companyBankAccounts,
            inArray(companyBankAccounts.currency, FX_REVALUATION_CURRENCIES),
          ),
        );
      const linked: { id: string; currency: 'INR' | 'USD'; glAccountId: string }[] = [];
      for (const account of accounts) {
        const [link] = await tx
          .select({ glAccountId: glAccountLinks.glAccountId })
          .from(glAccountLinks)
          .where(
            scoped(scope).where(
              glAccountLinks,
              and(
                eq(glAccountLinks.ownerType, 'company_bank_account'),
                eq(glAccountLinks.ownerId, account.id),
                eq(glAccountLinks.purpose, 'bank'),
              ),
            ),
          )
          .limit(1);
        if (link)
          linked.push({
            id: account.id,
            currency: account.currency as 'INR' | 'USD',
            glAccountId: link.glAccountId,
          });
      }
      if (linked.length > 0) {
        const unposted = await this.poster.unpostedCount(tx, scope, {
          from: '1900-01-01',
          to: asOfDate,
        });
        if (unposted > 0) {
          throw invalid(
            `Some events up to ${asOfDate} are not in the books yet, so the bank balances are not complete. Post them first.`,
            { count: unposted },
          );
        }
      }
      for (const account of linked) {
        const lines = await tx
          .select({
            currency: journalLines.currency,
            amount: journalLines.amount,
            debitNpr: journalLines.debitNpr,
            creditNpr: journalLines.creditNpr,
          })
          .from(journalLines)
          .where(
            scoped(scope).where(
              journalLines,
              and(
                eq(journalLines.glAccountId, account.glAccountId),
                eq(journalLines.generation, books.generation),
                lte(journalLines.accountingDate, asOfDate),
              ),
            ),
          );
        const balance = bankBalance(account.currency, lines);
        if (new Dec(balance.openAmount).isZero() && new Dec(balance.carryingNpr).isZero()) continue;
        candidates.push({
          openItemId: null,
          bankAccountId: account.id,
          side: 'bank',
          currency: account.currency,
          openAmount: balance.openAmount,
          carryingNpr: balance.carryingNpr,
        });
      }
    }

    const currencies = [...new Set(candidates.map((candidate) => candidate.currency))].sort();
    const rates: { currency: 'INR' | 'USD'; rateNpr: string; fxRateId: string }[] = [];
    const rateByCurrency = new Map<string, string>();
    const missing: string[] = [];
    for (const currency of currencies) {
      const rows = await tx
        .select({ id: fxRates.id, rateNpr: fxRates.rateNpr, rateDate: fxRates.rateDate })
        .from(fxRates)
        .where(
          and(
            eq(fxRates.tenantId, scope.tenantId),
            eq(fxRates.currency, currency),
            isNull(fxRates.supersededAt),
            lte(fxRates.rateDate, asOfDate),
          ),
        );
      const maxAge = PEGGED_CURRENCIES.includes(currency as (typeof PEGGED_CURRENCIES)[number])
        ? undefined
        : (await readSetting(tx, scope, 'fx.max_rate_age_days')).value;
      const chosen = pickRate(rows, asOfDate, maxAge);
      if (!chosen) {
        missing.push(currency);
        continue;
      }
      const rateNpr = new Dec(chosen.rateNpr).toFixed();
      rateByCurrency.set(currency, rateNpr);
      rates.push({ currency, rateNpr, fxRateId: chosen.id });
    }
    if (missing.length > 0) {
      throw new FxError('FX_RATE_MISSING', 'Some currencies have no exchange rate for this date', {
        currencies: missing.sort().join(', '),
        asOfDate,
      });
    }
    const lines: NewLine[] = candidates.map((candidate) => ({
      ...candidate,
      ...revalue({
        openAmount: candidate.openAmount,
        carryingNpr: candidate.carryingNpr,
        rateNpr: rateByCurrency.get(candidate.currency)!,
      }),
    }));
    return { rates, lines };
  }

  private async itemBalanceThrough(
    tx: DbTransaction,
    scope: TxScope,
    item: {
      id: string;
      side: 'receivable' | 'payable';
      currency: string;
      amount: string;
      amountNpr: string;
      fxRate: string;
      sourceType: string;
      customerPartyId: string | null;
      vendorPartyId: string | null;
    },
    asOfDate: string,
  ): Promise<{ amount: Dec; npr: Dec }> {
    const history = await tx
      .select()
      .from(openItemAllocations)
      .where(
        scoped(scope).where(
          openItemAllocations,
          and(
            or(
              eq(openItemAllocations.debitItemId, item.id),
              eq(openItemAllocations.creditItemId, item.id),
            ),
            sql`${openItemAllocations.createdAt} < ((${asOfDate}::date + 1)::timestamp at time zone 'Asia/Kathmandu')`,
          ),
        ),
      )
      .orderBy(asc(openItemAllocations.createdAt), asc(openItemAllocations.id))
      .limit(1_001);
    if (history.length > 1_000) {
      throw invalid(`Allocation history for item ${item.id} is too large to verify safely`, {
        count: history.length,
      });
    }
    const historyById = new Map(history.map((row) => [row.id, row]));
    const loadedById = new Map<string, Awaited<ReturnType<AllocationPostingLoader['load']>>>();
    const load = async (row: (typeof history)[number]) => {
      const cached = loadedById.get(row.id);
      if (cached !== undefined) return cached;
      const eventType = row.reversesAllocationId === null ? 'allocation' : 'allocation_reversed';
      const [event] = await tx
        .select()
        .from(postingEvents)
        .where(
          scoped(scope).where(
            postingEvents,
            and(
              eq(postingEvents.sourceType, 'allocation'),
              eq(postingEvents.sourceId, row.id),
              eq(postingEvents.event, eventType),
            ),
          ),
        );
      if (!event)
        throw invalid(`Allocation history for item ${item.id} has no matching posting event`, {
          allocationId: row.id,
        });
      const result = await this.allocationLoader.load(tx, scope, event);
      if (!result)
        throw invalid(`Allocation history for item ${item.id} cannot be resolved`, {
          allocationId: row.id,
        });
      const sourceFailure = (
        result as unknown as { sourceFailure?: { detail?: { cause?: string } } }
      ).sourceFailure;
      if (sourceFailure) {
        throw invalid(`Allocation history for item ${item.id} cannot be proven`, {
          allocationId: row.id,
          reason: sourceFailure.detail?.cause ?? 'unresolved_history',
        });
      }
      loadedById.set(row.id, result);
      return result;
    };

    const takes: RevaluationAllocationTake[] = [];
    const nprFor = (posting: Awaited<ReturnType<AllocationPostingLoader['load']>>, id: string) => {
      const component = posting?.components.find((candidate) => candidate.dims?.openItemId === id);
      if (!component) {
        throw invalid(`Allocation history for item ${item.id} has no frozen NPR take`, {
          openItemId: id,
        });
      }
      const amount = new Dec(component.amountNpr);
      if (amount.isNegative())
        throw invalid(`Allocation history for item ${item.id} has a negative NPR take`);
      return amount;
    };

    for (const row of history) {
      const date = kathmanduDay(row.createdAt);
      if (date > asOfDate) continue;
      const signedAmount = new Dec(row.amount);
      const touches = row.debitItemId === item.id || row.creditItemId === item.id;
      if (!touches) continue;
      if (row.reversesAllocationId === null) {
        const posting = await load(row);
        const consumed = nprFor(posting, item.id);
        if (!signedAmount.gt(0))
          throw invalid(`Allocation history for item ${item.id} has an invalid forward amount`);
        takes.push({
          id: row.id,
          amount: row.amount,
          date,
          reversesAllocationId: null,
          consumedNpr: consumed.toFixed(2),
        });
      } else {
        const parent = historyById.get(row.reversesAllocationId);
        if (!parent || parent.reversesAllocationId !== null) {
          throw invalid(`Allocation reversal for item ${item.id} has no verified parent`, {
            allocationId: row.id,
          });
        }
        if (kathmanduDay(parent.createdAt) > date) {
          throw invalid(`Allocation reversal for item ${item.id} predates its parent`, {
            allocationId: row.id,
          });
        }
        const reversal = await load(row);
        if (!reversal)
          throw invalid(`Allocation reversal for item ${item.id} cannot be loaded`, {
            allocationId: row.id,
          });
        if (!('reverses' in reversal)) {
          throw invalid(`Allocation reversal for item ${item.id} does not reverse its parent`, {
            allocationId: row.id,
          });
        }
        const parentPosting = await load(parent);
        const restored = nprFor(parentPosting, item.id);
        if (!signedAmount.isNegative() || !signedAmount.negated().eq(new Dec(parent.amount))) {
          throw invalid(
            `Allocation reversal for item ${item.id} does not match its parent amount`,
            { allocationId: row.id },
          );
        }
        takes.push({
          id: row.id,
          amount: row.amount,
          date,
          reversesAllocationId: parent.id,
          consumedNpr: restored.negated().toFixed(2),
        });
      }
    }
    const result = openItemThrough(item, takes, asOfDate);
    if (!result.ok) {
      throw invalid(`Allocation history for item ${item.id} cannot be proven: ${result.reason}`, {
        itemId: item.id,
      });
    }
    return result;
  }

  private async insertLines(
    tx: DbTransaction,
    scope: TxScope,
    runId: string,
    lines: readonly NewLine[],
  ) {
    if (lines.length === 0) return;
    await tx
      .insert(fxRevaluationLines)
      .values(lines.map(({ side: _side, ...line }) => ({ ...scope, runId, ...line })));
  }

  private async period(tx: DbTransaction, scope: TxScope, id: string) {
    const [period] = await tx
      .select()
      .from(fiscalPeriods)
      .where(scoped(scope).where(fiscalPeriods, eq(fiscalPeriods.id, id)));
    if (!period) throw notFound('Fiscal period');
    return period;
  }

  private async nextPeriod(tx: DbTransaction, scope: TxScope, endDate: string) {
    const [next] = await tx
      .select({ id: fiscalPeriods.id, startDate: fiscalPeriods.startDate })
      .from(fiscalPeriods)
      .where(scoped(scope).where(fiscalPeriods, eq(fiscalPeriods.startDate, shiftDay(endDate, 1))));
    return next;
  }

  private assertPeriodOpen(period: { status: string; name: string }) {
    if (period.status === 'hard_closed') {
      throw new FxError(
        'PERIOD_CLOSED',
        `${period.name} is closed. Use a date in an open period.`,
        {
          periodName: period.name,
        },
      );
    }
  }

  private async lockRun(tx: DbTransaction, scope: TxScope, id: string) {
    const [run] = await tx
      .select()
      .from(fxRevaluationRuns)
      .where(scoped(scope).where(fxRevaluationRuns, eq(fxRevaluationRuns.id, id)))
      .for('update');
    if (!run) throw notFound('Revaluation');
    return run;
  }

  private async detailInTx(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<FxRevaluationRunDetailDto> {
    const [row] = await tx
      .select({ run: fxRevaluationRuns, periodName: fiscalPeriods.name })
      .from(fxRevaluationRuns)
      .innerJoin(
        fiscalPeriods,
        and(
          eq(fiscalPeriods.tenantId, fxRevaluationRuns.tenantId),
          eq(fiscalPeriods.organizationId, fxRevaluationRuns.organizationId),
          eq(fiscalPeriods.id, fxRevaluationRuns.fiscalPeriodId),
        ),
      )
      .where(scoped(scope).where(fxRevaluationRuns, eq(fxRevaluationRuns.id, id)));
    if (!row) throw notFound('Revaluation');
    const lineRows = await tx
      .select({
        line: fxRevaluationLines,
        itemSide: openItems.side,
        documentDate: openItems.documentDate,
        partyName: parties.name,
        accountName: companyBankAccounts.name,
        bankName: companyBankAccounts.bankName,
        last4: companyBankAccounts.last4,
      })
      .from(fxRevaluationLines)
      .leftJoin(
        openItems,
        and(
          eq(openItems.tenantId, fxRevaluationLines.tenantId),
          eq(openItems.organizationId, fxRevaluationLines.organizationId),
          eq(openItems.id, fxRevaluationLines.openItemId),
        ),
      )
      .leftJoin(
        parties,
        and(
          eq(parties.tenantId, scope.tenantId),
          eq(parties.id, sql`coalesce(${openItems.customerPartyId}, ${openItems.vendorPartyId})`),
        ),
      )
      .leftJoin(
        companyBankAccounts,
        and(
          eq(companyBankAccounts.tenantId, fxRevaluationLines.tenantId),
          eq(companyBankAccounts.organizationId, fxRevaluationLines.organizationId),
          eq(companyBankAccounts.id, fxRevaluationLines.bankAccountId),
        ),
      )
      .where(scoped(scope).where(fxRevaluationLines, eq(fxRevaluationLines.runId, id)));
    const lines = lineRows.map(
      ({ line, itemSide, documentDate, partyName, accountName, bankName, last4 }) => {
        const side: RevaluationSide =
          line.bankAccountId !== null ? 'bank' : (itemSide ?? 'receivable');
        const label =
          line.bankAccountId !== null
            ? `${accountName ?? 'Bank account'} (${bankName ?? 'Unknown bank'} ...${last4 ?? '----'})`
            : `${partyName ?? 'Unknown party'} · ${documentDate ?? ''}`;
        return {
          id: line.id,
          runId: line.runId,
          openItemId: line.openItemId,
          bankAccountId: line.bankAccountId,
          currency: line.currency,
          openAmount: new Dec(line.openAmount).toFixed(),
          carryingNpr: new Dec(line.carryingNpr).toFixed(),
          revaluedNpr: new Dec(line.revaluedNpr).toFixed(),
          differenceNpr: new Dec(line.differenceNpr).toFixed(),
          createdAt: line.createdAt.toISOString(),
          label,
          side,
        };
      },
    );
    const sideOrder: Record<RevaluationSide, number> = { receivable: 0, payable: 1, bank: 2 };
    lines.sort((a, b) => sideOrder[a.side] - sideOrder[b.side] || a.label.localeCompare(b.label));
    return { ...this.runDto(row.run, row.periodName), lines };
  }

  private runDto(
    row: typeof fxRevaluationRuns.$inferSelect,
    periodName: string,
  ): FxRevaluationRunDto {
    return {
      id: row.id,
      fiscalPeriodId: row.fiscalPeriodId,
      asOfDate: row.asOfDate,
      rates: row.rates.map((rate) => ({
        currency: rate.currency,
        rateNpr: new Dec(rate.rateNpr).toFixed(),
        fxRateId: rate.fxRateId,
      })),
      status: row.status,
      approvalRequestId: row.approvalRequestId,
      preparedBy: row.preparedBy,
      postedAt: row.postedAt?.toISOString() ?? null,
      reversedAt: row.reversedAt?.toISOString() ?? null,
      totalGainNpr: new Dec(row.totalGainNpr).toFixed(),
      totalLossNpr: new Dec(row.totalLossNpr).toFixed(),
      version: row.version,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      periodName,
    };
  }

  private command(
    command: string,
    key: string,
    id: string | null,
    body: unknown,
    status: number,
    work: (tx: DbTransaction, scope: TxScope, actor: Actor) => Promise<FxRevaluationRunDetailDto>,
  ): Promise<FxRevaluationRunDetailDto> {
    const { scope, actor } = this.assertAny(['fx.revalue']);
    const run = async (tx: DbTransaction): Promise<FxRevaluationRunDetailDto> => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx, scope, actor) }),
      );
      return done.response;
    };
    return withTx(this.db, scope, actor, run).catch((error: unknown) => {
      if (error instanceof NoEligibleApprover) throw noApprover(error.reason);
      if (
        isConstraint(error, 'fx_revaluation_runs_tenant_org_period_draft_unique') ||
        isConstraint(error, 'fx_revaluation_runs_tenant_org_period_live_unique')
      ) {
        throw new FxError('FX_REVALUATION_EXISTS', 'A revaluation for this date already exists');
      }
      throw error;
    });
  }
}
