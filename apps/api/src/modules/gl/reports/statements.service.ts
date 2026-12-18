import type {
  BalanceSheetExportBody,
  BalanceSheetQuery,
  GlStatementExportBody,
  GlStatementQuery,
  ReportLayoutKind,
  StatementDto,
} from '@bos/contracts';
import {
  fiscalYears,
  glAccounts,
  journalLines,
  reportLayoutLines,
  reportLayouts,
  scoped,
} from '@bos/db';
import { BadRequestException, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, gte, lte, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { READ_ONLY, withTx, type DbTransaction, type TxScope } from '../../../platform/db/tx';
import { ExampleConfigRegistry } from '../engine/example-config.registry';
import { GlPosterService } from '../engine/gl-poster.service';
import { readBooks } from '../engine/journal-builder';
import { GlJournalsCaller } from '../journals/gl-journals.caller';
import {
  evaluateLayout,
  mappingProblems,
  matchesSelector,
  type EvaluatedLine,
  type StmtAccount,
  type StmtLine,
} from './statements.rules';

export const GL_REPORT_ERROR_CODES = {
  report_layout_missing: HttpStatus.CONFLICT,
  report_layout_not_draft: HttpStatus.CONFLICT,
  report_layout_invalid: HttpStatus.UNPROCESSABLE_ENTITY,
  report_layout_unmapped_accounts: HttpStatus.UNPROCESSABLE_ENTITY,
} as const;
export type GlReportErrorCode = keyof typeof GL_REPORT_ERROR_CODES;

export class GlReportError extends HttpException {
  constructor(
    readonly code: GlReportErrorCode,
    message: string,
    readonly details?: Record<string, string | number>,
  ) {
    super({ code, message, ...(details ? { details } : {}) }, GL_REPORT_ERROR_CODES[code]);
  }
}

const invalidRange = () =>
  new BadRequestException({
    code: 'bad_request',
    message: 'The end date must be on or after the start date',
  });
const invalidCompare = () =>
  new BadRequestException({
    code: 'bad_request',
    message: 'Give both comparison dates or neither',
  });

type DateRange = { from: string | null; to: string };
type Dimensions = { projectId?: string; costCenterId?: string; departmentId?: string };

@Injectable()
export class StatementsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlJournalsCaller,
    private readonly audit: AuditService,
    private readonly poster: GlPosterService,
    private readonly examples: ExampleConfigRegistry,
  ) {}

  profitAndLoss(query: GlStatementQuery): Promise<StatementDto> {
    return this.rangeStatement('profit_and_loss', query, {
      ...(query.projectId ? { projectId: query.projectId } : {}),
      ...(query.costCenterId ? { costCenterId: query.costCenterId } : {}),
      ...(query.departmentId ? { departmentId: query.departmentId } : {}),
    });
  }

  async rangeStatement(
    kind: 'profit_and_loss' | 'cash_flow',
    query: GlStatementQuery,
    dims: Dimensions,
  ): Promise<StatementDto> {
    validateRange(query.from, query.to);
    const hasCompareFrom = query.compareFrom !== undefined;
    const hasCompareTo = query.compareTo !== undefined;
    if (hasCompareFrom !== hasCompareTo) throw invalidCompare();
    if (hasCompareFrom && hasCompareTo) {
      validateRange(query.compareFrom!, query.compareTo!);
    }

    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      (tx) =>
        this.compute(tx, scope, {
          kind,
          range: { from: query.from, to: query.to },
          compare:
            query.compareFrom && query.compareTo
              ? { from: query.compareFrom, to: query.compareTo }
              : null,
          dims,
        }),
      READ_ONLY,
    );
  }

  async exportProfitAndLoss(query: GlStatementExportBody): Promise<StatementDto> {
    const dto = await this.profitAndLoss(query);
    await this.recordExport('profit_and_loss', dto.layoutId, {
      from: query.from,
      to: query.to,
    });
    return dto;
  }

  async balanceSheet(query: BalanceSheetQuery): Promise<StatementDto> {
    const { scope, actor } = this.caller.current();
    const dto = await withTx(
      this.db,
      scope,
      actor,
      (tx) =>
        this.compute(tx, scope, {
          kind: 'balance_sheet',
          range: { from: null, to: query.asOf },
          compare: query.compareAsOf ? { from: null, to: query.compareAsOf } : null,
          dims: {},
        }),
      READ_ONLY,
    );
    return dto;
  }

  async exportBalanceSheet(query: BalanceSheetExportBody): Promise<StatementDto> {
    const dto = await this.balanceSheet(query);
    await this.recordExport('balance_sheet', dto.layoutId, { asOf: query.asOf });
    return dto;
  }

  async compute(
    tx: DbTransaction,
    scope: TxScope,
    input: {
      kind: ReportLayoutKind;
      range: DateRange;
      compare: DateRange | null;
      dims: Dimensions;
    },
  ): Promise<StatementDto> {
    const books = await readBooks(tx, scope);
    const [layout] = await tx
      .select()
      .from(reportLayouts)
      .where(
        scoped(scope).where(
          reportLayouts,
          and(eq(reportLayouts.kind, input.kind), eq(reportLayouts.status, 'active')),
        ),
      )
      .limit(1);
    if (!layout) {
      throw new GlReportError('report_layout_missing', 'This report has no active layout yet', {
        kind: input.kind,
      });
    }

    const storedLines = await tx
      .select()
      .from(reportLayoutLines)
      .where(scoped(scope).where(reportLayoutLines, eq(reportLayoutLines.layoutId, layout.id)))
      .orderBy(asc(reportLayoutLines.lineNo));
    const lineNoById = new Map(storedLines.map((line) => [line.id, line.lineNo]));
    const lines: StmtLine[] = storedLines.map((line) => ({
      lineNo: line.lineNo,
      label: line.label,
      parentLineNo: line.parentLineId ? (lineNoById.get(line.parentLineId) ?? null) : null,
      kind: line.kind,
      selector: line.selector,
      sign: line.sign as 1 | -1,
    }));

    const accounts = (await tx
      .select({
        id: glAccounts.id,
        code: glAccounts.code,
        name: glAccounts.name,
        type: glAccounts.type,
        isPostable: glAccounts.isPostable,
        cashFlowTag: glAccounts.cashFlowTag,
      })
      .from(glAccounts)
      .where(scoped(scope).where(glAccounts))
      .orderBy(sql`lower(${glAccounts.code})`, asc(glAccounts.id))) as StmtAccount[];

    const sums = await this.sums(tx, scope, books.generation, input.range, input.dims);
    const comparedSums = input.compare
      ? await this.sums(tx, scope, books.generation, input.compare, input.dims)
      : null;
    const evaluated = evaluateLayout(lines, accounts, sums);
    const compared = comparedSums ? evaluateLayout(lines, accounts, comparedSums) : null;
    const comparedByNo = new Map(compared?.map((line) => [line.lineNo, line]) ?? []);
    const unmappedCodes = mappingProblems(input.kind, lines, accounts).unmapped;
    const unpostedEvents = await this.poster.unpostedCount(tx, scope);
    const reviewed =
      !layout.isExample &&
      (
        await Promise.all(this.examples.sources().map((source) => source.countExample(tx, scope)))
      ).every((count) => count === 0);
    const drillFrom = await this.drillFrom(tx, scope, input.range);

    return {
      kind: input.kind,
      layoutId: layout.id,
      isExample: layout.isExample,
      reviewed,
      from: input.range.from,
      to: input.range.to,
      compareFrom: input.compare?.from ?? null,
      compareTo: input.compare?.to ?? null,
      drillFrom,
      booksState: books.state,
      unpostedEvents,
      unmappedCodes,
      lines: evaluated.map((line) =>
        this.lineDto(
          line,
          lines.find((candidate) => candidate.lineNo === line.lineNo)!,
          accounts,
          comparedByNo,
          input.compare !== null,
        ),
      ),
    };
  }

  async recordExport(kind: string, entityId: string, meta: Record<string, string>): Promise<void> {
    const { scope, actor } = this.caller.current();
    await withTx(this.db, scope, actor, async (tx) => {
      await this.audit.record(tx, {
        action: 'gl.report.exported',
        entityType: 'report_layouts',
        entityId,
        meta: { kind, ...meta },
      });
    });
  }

  private async sums(
    tx: DbTransaction,
    scope: TxScope,
    generation: number,
    range: DateRange,
    dims: Dimensions,
  ): Promise<Map<string, string>> {
    const conditions = [
      scoped(scope).where(
        journalLines,
        and(
          eq(journalLines.generation, generation),
          lte(journalLines.accountingDate, range.to),
          ...(range.from === null ? [] : [gte(journalLines.accountingDate, range.from)]),
          ...(dims.projectId ? [eq(journalLines.projectId, dims.projectId)] : []),
          ...(dims.costCenterId ? [eq(journalLines.costCenterId, dims.costCenterId)] : []),
          ...(dims.departmentId ? [eq(journalLines.departmentId, dims.departmentId)] : []),
        ),
      ),
    ];
    const rows = await tx
      .select({
        accountId: journalLines.glAccountId,
        amount: sql<string>`coalesce(sum(${journalLines.debitNpr} - ${journalLines.creditNpr}), 0)::text`,
      })
      .from(journalLines)
      .where(and(...conditions))
      .groupBy(journalLines.glAccountId);
    return new Map(rows.map((row) => [row.accountId, row.amount]));
  }

  private async drillFrom(tx: DbTransaction, scope: TxScope, range: DateRange): Promise<string> {
    if (range.from !== null) return range.from;
    const [year] = await tx
      .select({ startDate: fiscalYears.startDate })
      .from(fiscalYears)
      .where(
        scoped(scope).where(
          fiscalYears,
          and(lte(fiscalYears.startDate, range.to), gte(fiscalYears.endDate, range.to)),
        ),
      )
      .limit(1);
    return year?.startDate ?? range.to;
  }

  private lineDto(
    evaluated: EvaluatedLine,
    line: StmtLine,
    accounts: readonly StmtAccount[],
    comparedByNo: ReadonlyMap<number, EvaluatedLine>,
    hasCompare: boolean,
  ): StatementDto['lines'][number] {
    const compared = comparedByNo.get(evaluated.lineNo);
    const comparedAccounts = new Map(
      compared?.accounts.map((account) => [account.id, account.amount]),
    );
    return {
      lineNo: evaluated.lineNo,
      label: evaluated.label,
      depth: evaluated.depth,
      kind: evaluated.kind,
      amountNpr: evaluated.amount,
      compareNpr: hasCompare ? (compared?.amount ?? '0.00') : null,
      accountIds:
        line.kind === 'accounts'
          ? accounts
              .filter((account) => matchesSelector(account, line.selector))
              .map((account) => account.id)
          : [],
      accounts: evaluated.accounts.map((account) => ({
        id: account.id,
        code: account.code,
        name: account.name,
        amountNpr: account.amount,
        compareNpr: hasCompare ? (comparedAccounts.get(account.id) ?? '0.00') : null,
      })),
    };
  }
}

function validateRange(from: string, to: string): void {
  if (from > to) throw invalidRange();
}
