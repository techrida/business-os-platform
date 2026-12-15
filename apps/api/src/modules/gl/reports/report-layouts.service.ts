import type {
  CreateReportLayoutBody,
  ReportLayoutDetailDto,
  ReportLayoutDto,
  ReportLayoutLineDto,
  ReportLayoutListQuery,
  SaveReportLayoutBody,
  VersionBody,
} from '@bos/contracts';
import { glAccounts, reportLayoutLines, reportLayouts, scoped } from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';

import { AuditService } from '../../../platform/audit/audit.service';
import { DB, type Db } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import {
  READ_ONLY,
  withTx,
  type Actor,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';
import type { ExampleConfigSource } from '../engine/example-config.registry';
import { GlJournalsCaller } from '../journals/gl-journals.caller';
import {
  mappingProblems,
  templateLines,
  validateLayout,
  type StmtAccount,
  type StmtLine,
} from './statements.rules';
import { GlReportError } from './statements.service';

const notFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Report layout not found' });
const conflict = (message = 'The record changed since you opened it') =>
  new ConflictException({ code: 'conflict', message });
const badRequest = (message: string) => new BadRequestException({ code: 'bad_request', message });

@Injectable()
export class ReportLayoutsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlJournalsCaller,
    private readonly audit: AuditService,
  ) {}

  list(query: ReportLayoutListQuery): Promise<ReportLayoutDto[]> {
    const { scope, actor } = this.caller.current();
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        const t = reportLayouts;
        const rows = await tx
          .select()
          .from(t)
          .where(
            scoped(scope).where(t, query.kind === undefined ? undefined : eq(t.kind, query.kind)),
          )
          .orderBy(asc(t.kind), desc(t.version), asc(t.id));
        return rows.map(layoutDto);
      },
      READ_ONLY,
    );
  }

  detail(id: string): Promise<ReportLayoutDetailDto> {
    const { scope, actor } = this.caller.current();
    return withTx(this.db, scope, actor, (tx) => this.detailTx(tx, scope, id), READ_ONLY);
  }

  create(body: CreateReportLayoutBody, key: string): Promise<ReportLayoutDetailDto> {
    return this.command('report_layout.create', key, null, body, 201, async (tx, scope) => {
      let sourceLines = templateLines(body.kind);
      if (body.copyFromId) {
        const source = await this.findLayout(tx, scope, body.copyFromId);
        if (!source) throw notFound();
        if (source.kind !== body.kind) throw badRequest('Copy a layout of the same kind');
        sourceLines = (await this.detailTx(tx, scope, source.id)).lines.map(lineInput);
      }

      const [max] = await tx
        .select({ version: sql<number>`coalesce(max(${reportLayouts.version}), 0)::int` })
        .from(reportLayouts)
        .where(scoped(scope).where(reportLayouts, eq(reportLayouts.kind, body.kind)));
      const layoutNo = (max?.version ?? 0) + 1;
      let row: typeof reportLayouts.$inferSelect;
      try {
        const [created] = await tx
          .insert(reportLayouts)
          .values(
            scoped(scope).values({
              kind: body.kind,
              name: body.name,
              version: layoutNo,
              status: 'draft',
              isExample: true,
            }),
          )
          .returning();
        if (!created) throw new Error('Report layout was not created');
        row = created;
      } catch (error) {
        if (isUniqueViolation(error))
          throw conflict('Another layout was created at the same time; try again');
        throw error;
      }

      await this.writeLines(tx, scope, row.id, sourceLines);
      await this.audit.record(tx, {
        action: 'gl.report_layout.saved',
        entityType: 'report_layouts',
        entityId: row.id,
        meta: { kind: body.kind, layoutNo, copyFromId: body.copyFromId ?? '' },
      });
      return this.detailTx(tx, scope, row.id);
    });
  }

  save(id: string, body: SaveReportLayoutBody, key: string): Promise<ReportLayoutDetailDto> {
    throw new Error('not implemented');
    return this.command('report_layout.save', key, id, body, 200, async (tx, scope) => {
      const row = await this.lockLayout(tx, scope, id);
      this.assertVersion(row.rowVersion, body.expectedVersion);
      this.assertDraft(row.status);
      const problem = validateLayout(body.lines);
      if (problem) {
        throw new GlReportError('report_layout_invalid', 'The layout is not valid', problem);
      }

      await tx
        .delete(reportLayoutLines)
        .where(scoped(scope).where(reportLayoutLines, eq(reportLayoutLines.layoutId, id)));
      await this.writeLines(tx, scope, id, body.lines);
      await tx
        .update(reportLayouts)
        .set({
          name: body.name,
          isExample: true,
          signoffId: null,
          rowVersion: row.rowVersion + 1,
          updatedAt: new Date(),
        })
        .where(scoped(scope).where(reportLayouts, eq(reportLayouts.id, id)));
      await this.audit.record(tx, {
        action: 'gl.report_layout.saved',
        entityType: 'report_layouts',
        entityId: id,
        before: layoutDto(row),
        meta: { lineCount: body.lines.length },
      });
      return this.detailTx(tx, scope, id);
    });
  }

  activate(id: string, body: VersionBody, key: string): Promise<ReportLayoutDto> {
    throw new Error('not implemented');
    return this.command('report_layout.activate', key, id, body, 200, async (tx, scope) => {
      const target = await this.findLayout(tx, scope, id);
      if (!target) throw notFound();
      const rows = await tx
        .select()
        .from(reportLayouts)
        .where(scoped(scope).where(reportLayouts, eq(reportLayouts.kind, target.kind)))
        .orderBy(asc(reportLayouts.id))
        .for('update');
      const row = rows.find((candidate) => candidate.id === id);
      if (!row) throw notFound();
      this.assertVersion(row.rowVersion, body.expectedVersion);
      this.assertDraft(row.status);

      const lines = await this.stmtLines(tx, scope, id);
      const problem = validateLayout(lines);
      if (problem) {
        throw new GlReportError('report_layout_invalid', 'The layout is not valid', problem);
      }
      const accounts = await tx
        .select({
          id: glAccounts.id,
          code: glAccounts.code,
          name: glAccounts.name,
          type: glAccounts.type,
          isPostable: glAccounts.isPostable,
          cashFlowTag: glAccounts.cashFlowTag,
        })
        .from(glAccounts)
        .where(scoped(scope).where(glAccounts));
      const coverage = mappingProblems(row.kind, lines, accounts as StmtAccount[]);
      if (coverage.duplicated.length > 0) {
        throw new GlReportError('report_layout_invalid', 'The layout is not valid', {
          codes: formatCodes(coverage.duplicated),
          problem: 'picked by more than one line',
        });
      }
      if (coverage.unmapped.length > 0) {
        throw new GlReportError(
          'report_layout_unmapped_accounts',
          'Some accounts are on no line of the layout',
          { codes: formatCodes(coverage.unmapped) },
        );
      }

      const previous = rows.find((candidate) => candidate.status === 'active');
      const now = new Date();
      if (previous) {
        await tx
          .update(reportLayouts)
          .set({ status: 'retired', rowVersion: previous.rowVersion + 1, updatedAt: now })
          .where(scoped(scope).where(reportLayouts, eq(reportLayouts.id, previous.id)));
      }
      const [activated] = await tx
        .update(reportLayouts)
        .set({ status: 'active', rowVersion: row.rowVersion + 1, updatedAt: now })
        .where(scoped(scope).where(reportLayouts, eq(reportLayouts.id, id)))
        .returning();
      if (!activated) throw notFound();
      await this.audit.record(tx, {
        action: 'gl.report_layout.activated',
        entityType: 'report_layouts',
        entityId: id,
        before: layoutDto(row),
        after: layoutDto(activated),
        meta: {
          kind: row.kind,
          layoutNo: row.version,
          retiredId: previous?.id ?? '',
        },
      });
      return layoutDto(activated);
    });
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
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { id, body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx, scope, actor) }),
      );
      return done.response;
    });
  }

  private async findLayout(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<typeof reportLayouts.$inferSelect | undefined> {
    const [row] = await tx
      .select()
      .from(reportLayouts)
      .where(scoped(scope).where(reportLayouts, eq(reportLayouts.id, id)))
      .limit(1);
    return row;
  }

  private async lockLayout(tx: DbTransaction, scope: TxScope, id: string) {
    const [row] = await tx
      .select()
      .from(reportLayouts)
      .where(scoped(scope).where(reportLayouts, eq(reportLayouts.id, id)))
      .for('update');
    if (!row) throw notFound();
    return row;
  }

  private async detailTx(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<ReportLayoutDetailDto> {
    const row = await this.findLayout(tx, scope, id);
    if (!row) throw notFound();
    const lines = await tx
      .select()
      .from(reportLayoutLines)
      .where(scoped(scope).where(reportLayoutLines, eq(reportLayoutLines.layoutId, id)))
      .orderBy(asc(reportLayoutLines.lineNo));
    const numberById = new Map(lines.map((line) => [line.id, line.lineNo]));
    return {
      ...layoutDto(row),
      lines: lines.map((line) => ({
        id: line.id,
        lineNo: line.lineNo,
        label: line.label,
        parentLineNo: line.parentLineId ? (numberById.get(line.parentLineId) ?? null) : null,
        kind: line.kind,
        selector: line.selector,
        sign: line.sign as 1 | -1,
      })),
    };
  }

  private async stmtLines(tx: DbTransaction, scope: TxScope, id: string): Promise<StmtLine[]> {
    const detail = await this.detailTx(tx, scope, id);
    return detail.lines.map(lineInput);
  }

  private async writeLines(
    tx: DbTransaction,
    scope: TxScope,
    layoutId: string,
    lines: readonly StmtLine[],
  ): Promise<void> {
    if (lines.length === 0) return;
    const created = await tx
      .insert(reportLayoutLines)
      .values(
        lines.map((line) =>
          scoped(scope).values({
            layoutId,
            lineNo: line.lineNo,
            label: line.label,
            parentLineId: null,
            kind: line.kind,
            selector: line.selector,
            sign: line.sign,
          }),
        ),
      )
      .returning({ id: reportLayoutLines.id, lineNo: reportLayoutLines.lineNo });
    const idByNumber = new Map(created.map((line) => [line.lineNo, line.id]));
    for (const line of lines) {
      if (line.parentLineNo === null) continue;
      const parentLineId = idByNumber.get(line.parentLineNo);
      if (!parentLineId) throw new Error(`Missing parent line ${line.parentLineNo}`);
      await tx
        .update(reportLayoutLines)
        .set({ parentLineId })
        .where(
          scoped(scope).where(
            reportLayoutLines,
            and(
              eq(reportLayoutLines.layoutId, layoutId),
              eq(reportLayoutLines.lineNo, line.lineNo),
            ),
          ),
        );
    }
  }

  private assertVersion(actual: number, expected: number): void {
    if (actual !== expected) throw conflict();
  }

  private assertDraft(status: string): void {
    if (status !== 'draft') {
      throw new GlReportError('report_layout_not_draft', 'Only a draft layout can be changed');
    }
  }
}

export const reportLayoutsExampleSource: ExampleConfigSource = {
  table: 'report_layouts',
  area: 'statements',
  async countExample(tx: DbTransaction, scope: TxScope): Promise<number> {
    throw new Error('not implemented');
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(reportLayouts)
      .where(
        scoped(scope).where(
          reportLayouts,
          and(eq(reportLayouts.status, 'active'), eq(reportLayouts.isExample, true)),
        ),
      );
    return row?.count ?? 0;
  },
  async markReviewed(
    tx: DbTransaction,
    scope: TxScope,
    ids: readonly string[],
    signoffId: string,
  ): Promise<number> {
    throw new Error('not implemented');
    if (ids.length === 0) return 0;
    const rows = await tx
      .update(reportLayouts)
      .set({ isExample: false, signoffId, updatedAt: new Date() })
      .where(
        scoped(scope).where(
          reportLayouts,
          and(inArray(reportLayouts.id, [...ids]), eq(reportLayouts.isExample, true)),
        ),
      )
      .returning({ id: reportLayouts.id });
    return rows.length;
  },
};

function layoutDto(row: typeof reportLayouts.$inferSelect): ReportLayoutDto {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    layoutNo: row.version,
    status: row.status,
    isExample: row.isExample,
    signoffId: row.signoffId ?? null,
    version: row.rowVersion,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function lineInput(line: ReportLayoutLineDto): StmtLine {
  return {
    lineNo: line.lineNo,
    label: line.label,
    parentLineNo: line.parentLineNo,
    kind: line.kind,
    selector: line.selector,
    sign: line.sign,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

function formatCodes(codes: readonly string[]): string {
  const shown = codes.slice(0, 50);
  return codes.length > 50 ? `${shown.join(', ')}, ...` : shown.join(', ');
}
