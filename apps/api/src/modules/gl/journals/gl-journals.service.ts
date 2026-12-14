import {
  type AccountLedgerDto,
  type AccountLedgerQuery,
  type JournalDetailDto,
  type JournalDto,
  type JournalExportBody,
  type JournalListQuery,
  type ReasonVersionBody,
} from '@bos/contracts';
import {
  costCenters,
  fiscalPeriods,
  glAccounts,
  journalLines,
  journals,
  parties,
  projects,
  scoped,
} from '@bos/db';
import { can } from '../../../platform/authz/can';
import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { READ_ONLY, withTx } from '../../../platform/db/tx';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, count, desc, eq, exists, gte, ilike, inArray, lte, sql } from 'drizzle-orm';

import { GlJournalsCaller } from './gl-journals.caller';
import { canSeeEmployee, journalSourceHref } from './gl-journals.rules';
import { GlRepostService } from '../engine/gl-repost.service';
import { moneyToString, parseMoney } from '@bos/money-rules';

export { GL_JOURNAL_ERROR_CODES, GlJournalError } from './gl-journals.errors';

const notFound = () => new NotFoundException({ code: 'not_found', message: 'Not found' });
const MAX_EXPORT_ROWS = 10_000;

type JournalRow = typeof journals.$inferSelect;
type JournalDtoExtras = { periodName: string | null; superseded: boolean };

function journalDto(row: JournalRow, extra: JournalDtoExtras): JournalDto {
  return {
    id: row.id,
    postingEventId: row.postingEventId,
    revision: row.revision,
    number: row.number,
    seq: row.seq,
    fiscalYear: row.fiscalYear,
    fiscalPeriodId: row.fiscalPeriodId,
    accountingDate: row.accountingDate,
    documentDate: row.documentDate,
    journalType: row.journalType,
    reversesJournalId: row.reversesJournalId,
    ruleSetId: row.ruleSetId,
    sourceType: row.sourceType,
    sourceId: row.sourceId,
    sourceNumber: row.sourceNumber,
    memo: row.memo,
    totalNpr: moneyToString(parseMoney(row.totalNpr)),
    postedBy: row.postedBy,
    createdAt: row.createdAt.toISOString(),
    ...extra,
  };
}

function escapedPrefix(value: string): string {
  return value.replace(/[\\%_]/g, (m) => `\\${m}`);
}

@Injectable()
export class GlJournalsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlJournalsCaller,
    private readonly audit: AuditService,
    private readonly repost: GlRepostService,
  ) {}

  async list(query: JournalListQuery): Promise<{ items: JournalDto[]; total: number }> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const { readBooks } = await import('../engine/journal-builder');
        const books = await readBooks(tx, scope);
        if (books.generation === 0) return { items: [], total: 0 };
        const where = this.listWhere(tx, scope, books.generation, query);
        const [{ total = 0 } = { total: 0 }] = await tx
          .select({ total: count() })
          .from(journals)
          .where(and(scoped(scope).where(journals), where));
        const rows = await tx
          .select({ row: journals, periodName: fiscalPeriods.name })
          .from(journals)
          .leftJoin(
            fiscalPeriods,
            and(
              eq(fiscalPeriods.id, journals.fiscalPeriodId),
              eq(fiscalPeriods.tenantId, journals.tenantId),
              eq(fiscalPeriods.organizationId, journals.organizationId),
            ),
          )
          .where(and(scoped(scope).where(journals), where))
          .orderBy(
            desc(journals.accountingDate),
            desc(journals.seq),
            desc(journals.createdAt),
            desc(journals.id),
          )
          .limit(query.limit)
          .offset(query.offset);
        const ids = rows.map((x) => x.row.id);
        const reversed = ids.length
          ? await tx
              .select({ id: journals.reversesJournalId })
              .from(journals)
              .where(and(scoped(scope).where(journals), inArray(journals.reversesJournalId, ids)))
          : [];
        const superseded = new Set(reversed.map((x) => x.id));
        return {
          items: rows.map(({ row, periodName }) =>
            journalDto(row, { periodName, superseded: superseded.has(row.id) }),
          ),
          total,
        };
      },
      READ_ONLY,
    );
  }

  async exportList(body: JournalExportBody): Promise<JournalDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, async (tx) => {
      const { readBooks } = await import('../engine/journal-builder');
      const books = await readBooks(tx, scope);
      const rows =
        books.generation === 0
          ? []
          : await tx
              .select({ row: journals, periodName: fiscalPeriods.name })
              .from(journals)
              .leftJoin(
                fiscalPeriods,
                and(
                  eq(fiscalPeriods.id, journals.fiscalPeriodId),
                  eq(fiscalPeriods.tenantId, journals.tenantId),
                  eq(fiscalPeriods.organizationId, journals.organizationId),
                ),
              )
              .where(
                and(
                  scoped(scope).where(journals),
                  this.listWhere(tx, scope, books.generation, body),
                ),
              )
              .orderBy(
                desc(journals.accountingDate),
                desc(journals.seq),
                desc(journals.createdAt),
                desc(journals.id),
              )
              .limit(MAX_EXPORT_ROWS);
      const ids = rows.map((x) => x.row.id);
      const reversed = ids.length
        ? await tx
            .select({ id: journals.reversesJournalId })
            .from(journals)
            .where(and(scoped(scope).where(journals), inArray(journals.reversesJournalId, ids)))
        : [];
      await this.audit.record(tx, {
        action: 'gl.journal.exported',
        entityType: 'journals',
        entityId: scope.organizationId,
        meta: { rows: String(rows.length) },
      });
      const superseded = new Set(reversed.map((x) => x.id));
      return rows.map(({ row, periodName }) =>
        journalDto(row, { periodName, superseded: superseded.has(row.id) }),
      );
    });
  }

  async get(id: string): Promise<JournalDetailDto> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const { readBooks } = await import('../engine/journal-builder');
        const books = await readBooks(tx, scope);
        const [found] = await tx
          .select({ row: journals, periodName: fiscalPeriods.name })
          .from(journals)
          .leftJoin(
            fiscalPeriods,
            and(
              eq(fiscalPeriods.id, journals.fiscalPeriodId),
              eq(fiscalPeriods.tenantId, journals.tenantId),
              eq(fiscalPeriods.organizationId, journals.organizationId),
            ),
          )
          .where(
            and(
              scoped(scope).where(journals),
              eq(journals.id, id),
              eq(journals.generation, books.generation),
            ),
          )
          .limit(1);
        if (!found) throw notFound();
        const row = found.row;
        const grants = {
          payrollRunRead: can(principal, 'payroll.run.read').allowed,
          expenseRead: can(principal, 'expense.read').allowed,
        };
        const lines = await tx
          .select({
            line: journalLines,
            accountId: glAccounts.id,
            accountCode: glAccounts.code,
            accountName: glAccounts.name,
            partyName: parties.name,
            projectName: projects.name,
            costCenterName: costCenters.name,
          })
          .from(journalLines)
          .innerJoin(
            glAccounts,
            and(
              eq(glAccounts.id, journalLines.glAccountId),
              eq(glAccounts.tenantId, journalLines.tenantId),
              eq(glAccounts.organizationId, journalLines.organizationId),
            ),
          )
          .leftJoin(
            parties,
            eq(
              parties.id,
              sql`coalesce(${journalLines.customerPartyId}, ${journalLines.vendorPartyId})`,
            ),
          )
          .leftJoin(projects, eq(projects.id, journalLines.projectId))
          .leftJoin(costCenters, eq(costCenters.id, journalLines.costCenterId))
          .where(
            and(
              scoped(scope).where(journalLines),
              eq(journalLines.journalId, id),
              eq(journalLines.generation, books.generation),
            ),
          )
          .orderBy(asc(journalLines.lineNo));
        const [reversed] = await tx
          .select({ id: journals.id })
          .from(journals)
          .where(
            and(
              scoped(scope).where(journals),
              eq(journals.reversesJournalId, id),
              eq(journals.generation, books.generation),
            ),
          )
          .limit(1);
        return {
          ...journalDto(row, { periodName: found.periodName, superseded: reversed !== undefined }),
          sourceHref: journalSourceHref(row.sourceType, row.sourceId),
          reversedByJournalId: reversed?.id ?? null,
          lines: lines.map(
            ({
              line,
              accountId,
              accountCode,
              accountName,
              partyName,
              projectName,
              costCenterName,
            }) => {
              const hiddenEmployee =
                line.employeeId !== null && !canSeeEmployee(row.journalType, grants);
              return {
                id: line.id,
                journalId: line.journalId,
                lineNo: line.lineNo,
                glAccountId: line.glAccountId,
                debitNpr: moneyToString(parseMoney(line.debitNpr)),
                creditNpr: moneyToString(parseMoney(line.creditNpr)),
                currency: line.currency,
                amount: moneyToString(parseMoney(line.amount)),
                fxRate: line.fxRate,
                componentKey: line.componentKey,
                accountingDate: line.accountingDate,
                customerPartyId: line.customerPartyId,
                vendorPartyId: line.vendorPartyId,
                account: { id: accountId, code: accountCode, name: accountName },
                employeeId: hiddenEmployee ? null : line.employeeId,
                projectId: line.projectId,
                costCenterId: line.costCenterId,
                departmentId: line.departmentId,
                taxCodeId: line.taxCodeId,
                withholdingCodeId: line.withholdingCodeId,
                bankAccountId: line.bankAccountId,
                cashAccountId: line.cashAccountId,
                assetId: line.assetId,
                openItemId: line.openItemId,
                memo: line.memo,
                partyName: line.employeeId !== null ? null : partyName,
                projectName,
                costCenterName,
              };
            },
          ),
        };
      },
      READ_ONLY,
    );
  }

  async repostJournal(id: string, body: ReasonVersionBody, key: string): Promise<JournalDto> {
    const { scope, actor } = this.caller.current();
    if (actor.kind !== 'user') throw new Error('A user must repost a journal');
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'gl_journal.repost',
          key,
          body: { id, body, organizationId: scope.organizationId },
        },
        async () => {
          const result = await this.repost.repost(tx, scope, actor, id, body);
          return {
            status: 202,
            response: journalDto(result.row, { periodName: result.periodName, superseded: false }),
          };
        },
      );
      return done.response;
    });
  }

  async accountLedger(
    accountId: string,
    query: AccountLedgerQuery,
  ): Promise<{ ledger: AccountLedgerDto; total: number }> {
    return this.readLedger(accountId, query, false);
  }

  async exportLedger(
    accountId: string,
    body: Omit<AccountLedgerQuery, 'limit' | 'offset'>,
  ): Promise<AccountLedgerDto> {
    const result = await this.readLedger(
      accountId,
      { ...body, limit: MAX_EXPORT_ROWS, offset: 0 },
      true,
    );
    return result.ledger;
  }

  private listWhere(
    tx: DbTransaction,
    scope: { tenantId: string; organizationId: string },
    generation: number,
    q: Partial<JournalListQuery | JournalExportBody>,
  ) {
    const where = [scoped(scope).where(journals), eq(journals.generation, generation)];
    if (q.from) where.push(gte(journals.accountingDate, q.from));
    if (q.to) where.push(lte(journals.accountingDate, q.to));
    if (q.journalType) where.push(eq(journals.journalType, q.journalType));
    if (q.sourceType) where.push(eq(journals.sourceType, q.sourceType));
    if (q.number) where.push(ilike(journals.number, `${escapedPrefix(q.number)}%`));
    if (q.periodId) where.push(eq(journals.fiscalPeriodId, q.periodId));
    if (q.accountId)
      where.push(
        exists(
          tx
            .select({ id: journalLines.id })
            .from(journalLines)
            .where(
              and(
                scoped(scope).where(journalLines),
                eq(journalLines.journalId, journals.id),
                eq(journalLines.glAccountId, q.accountId),
              ),
            ),
        ),
      );
    return and(...where);
  }

  private async readLedger(
    accountId: string,
    query: AccountLedgerQuery,
    auditExport: boolean,
  ): Promise<{ ledger: AccountLedgerDto; total: number }> {
    const { scope, actor, principal } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const { readBooks } = await import('../engine/journal-builder');
        const books = await readBooks(tx, scope);
        const [account] = await tx
          .select({ id: glAccounts.id, code: glAccounts.code, name: glAccounts.name })
          .from(glAccounts)
          .where(and(scoped(scope).where(glAccounts), eq(glAccounts.id, accountId)))
          .limit(1);
        if (!account) throw notFound();
        const accounts = await tx
          .select({ id: glAccounts.id, parentId: glAccounts.parentId })
          .from(glAccounts)
          .where(scoped(scope).where(glAccounts));
        const ids = new Set([accountId]);
        let changed = true;
        while (changed) {
          changed = false;
          for (const item of accounts)
            if (item.parentId && ids.has(item.parentId) && !ids.has(item.id)) {
              ids.add(item.id);
              changed = true;
            }
        }
        if (books.generation === 0) {
          if (auditExport)
            await this.audit.record(tx, {
              action: 'gl.ledger.exported',
              entityType: 'gl_accounts',
              entityId: accountId,
              meta: { from: query.from, to: query.to },
            });
          return {
            ledger: { account, openingNpr: '0.00', closingNpr: '0.00', lines: [] },
            total: 0,
          };
        }
        const filters = [
          scoped(scope).where(journalLines),
          eq(journalLines.generation, books.generation),
          inArray(journalLines.glAccountId, [...ids]),
        ];
        if (query.projectId) filters.push(eq(journalLines.projectId, query.projectId));
        if (query.costCenterId) filters.push(eq(journalLines.costCenterId, query.costCenterId));
        const [openingRow] = await tx
          .select({
            amount: sql<string>`coalesce(sum(${journalLines.debitNpr} - ${journalLines.creditNpr}), 0)::text`,
          })
          .from(journalLines)
          .where(and(...filters, sql`${journalLines.accountingDate} < ${query.from}`));
        const opening = parseMoney(openingRow?.amount ?? '0');
        const [{ total = 0 } = { total: 0 }] = await tx
          .select({ total: count() })
          .from(journalLines)
          .where(
            and(
              ...filters,
              gte(journalLines.accountingDate, query.from),
              lte(journalLines.accountingDate, query.to),
            ),
          );
        const limit = auditExport ? MAX_EXPORT_ROWS : query.limit;
        const offset = auditExport ? 0 : query.offset;
        const rows = await tx.execute(sql`
        WITH selected AS (
          SELECT jl.id, jl.journal_id, jl.line_no, jl.accounting_date, jl.debit_npr, jl.credit_npr, jl.memo,
                 j.number AS journal_number, j.seq, j.created_at, j.source_type, j.source_number, j.memo AS journal_memo,
                 jl.customer_party_id, jl.vendor_party_id, jl.employee_id,
                 sum(jl.debit_npr - jl.credit_npr) OVER (ORDER BY jl.accounting_date, j.seq NULLS LAST, j.created_at, j.id, jl.line_no ROWS UNBOUNDED PRECEDING) AS delta
            FROM app.journal_lines jl
            JOIN app.journals j ON j.tenant_id = jl.tenant_id AND j.organization_id = jl.organization_id AND j.id = jl.journal_id AND j.generation = jl.generation
           WHERE jl.tenant_id = ${scope.tenantId} AND jl.organization_id = ${scope.organizationId}
             AND jl.generation = ${books.generation} AND jl.gl_account_id = ANY(${sql.param([...ids])}::uuid[])
             AND jl.accounting_date BETWEEN ${query.from} AND ${query.to}
             ${query.projectId ? sql`AND jl.project_id = ${query.projectId}` : sql``}
             ${query.costCenterId ? sql`AND jl.cost_center_id = ${query.costCenterId}` : sql``}
           ORDER BY jl.accounting_date, j.seq NULLS LAST, j.created_at, j.id, jl.line_no
           LIMIT ${limit} OFFSET ${offset}
        )
        SELECT s.*, (${opening.toString()}::numeric + s.delta)::text AS balance_npr,
               p.name AS party_name
          FROM selected s
          LEFT JOIN app.parties p ON p.id = coalesce(s.customer_party_id, s.vendor_party_id)
         ORDER BY s.accounting_date, s.seq NULLS LAST, s.created_at, s.journal_id, s.line_no`);
        const allSums = await tx
          .select({
            amount: sql<string>`coalesce(sum(${journalLines.debitNpr} - ${journalLines.creditNpr}), 0)::text`,
          })
          .from(journalLines)
          .where(
            and(
              ...filters,
              gte(journalLines.accountingDate, query.from),
              lte(journalLines.accountingDate, query.to),
            ),
          );
        const closing = opening.plus(parseMoney(allSums[0]?.amount ?? '0'));
        if (auditExport)
          await this.audit.record(tx, {
            action: 'gl.ledger.exported',
            entityType: 'gl_accounts',
            entityId: accountId,
            meta: { from: query.from, to: query.to },
          });
        const grants = {
          payrollRunRead: can(principal, 'payroll.run.read').allowed,
          expenseRead: can(principal, 'expense.read').allowed,
        };
        const lines = rows.rows.map((x) => ({
          journalId: String(x.journal_id),
          journalNumber: x.journal_number as string | null,
          accountingDate: String(x.accounting_date),
          sourceType: String(x.source_type),
          sourceNumber: x.source_number as string | null,
          memo: (x.memo ?? x.journal_memo) as string | null,
          debitNpr: moneyToString(parseMoney(String(x.debit_npr))),
          creditNpr: moneyToString(parseMoney(String(x.credit_npr))),
          balanceNpr: moneyToString(parseMoney(String(x.balance_npr))),
          partyName: x.employee_id ? null : (x.party_name as string | null),
        }));
        void grants;
        return {
          ledger: {
            account,
            openingNpr: moneyToString(opening),
            closingNpr: moneyToString(closing),
            lines,
          },
          total,
        };
      },
      auditExport ? undefined : READ_ONLY,
    );
  }
}
