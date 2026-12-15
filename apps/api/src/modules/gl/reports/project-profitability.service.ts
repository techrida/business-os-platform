import type {
  ProjectProfitabilityDto,
  ProjectProfitabilityExportBody,
  ProjectProfitabilityQuery,
} from '@bos/contracts';
import { glAccounts, journalLines, projects, scoped, timesheetEntries } from '@bos/db';
import { moneyToString, parseMoney } from '@bos/money-rules';
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, gte, inArray, isNotNull, lte, sql } from 'drizzle-orm';

import { can } from '../../../platform/authz/can';
import { DB, type Db } from '../../../platform/db/db.module';
import { READ_ONLY, withTx } from '../../../platform/db/tx';
import { ExampleConfigRegistry } from '../engine/example-config.registry';
import { GlPosterService } from '../engine/gl-poster.service';
import { readBooks } from '../engine/journal-builder';
import { GlJournalsCaller } from '../journals/gl-journals.caller';
import { profitabilityRow } from './project-profitability.rules';
import { StatementsService } from './statements.service';

const invalidRange = () =>
  new BadRequestException({
    code: 'bad_request',
    message: 'The end date must be on or after the start date',
  });

const projectNotFound = () =>
  new NotFoundException({ code: 'not_found', message: 'Project not found' });

@Injectable()
export class ProjectProfitabilityService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: GlJournalsCaller,
    private readonly statements: StatementsService,
    private readonly poster: GlPosterService,
    private readonly examples: ExampleConfigRegistry,
  ) {}

  async report(query: ProjectProfitabilityQuery): Promise<ProjectProfitabilityDto> {
    const { scope, actor, principal } = this.caller.current();

    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        if (query.projectId) {
          const [project] = await tx
            .select({ id: projects.id })
            .from(projects)
            .where(scoped(scope).where(projects, eq(projects.id, query.projectId)))
            .limit(1);
          if (!project) throw projectNotFound();
        }
        if (query.from > query.to) throw invalidRange();

        const books = await readBooks(tx, scope);
        const ledgerSums = await tx
          .select({
            projectId: journalLines.projectId,
            revenue: sql<string>`coalesce(sum(case when ${glAccounts.type} = 'income' then ${journalLines.creditNpr} - ${journalLines.debitNpr} else 0 end), 0)`,
            cost: sql<string>`coalesce(sum(case when ${glAccounts.type} = 'expense' then ${journalLines.debitNpr} - ${journalLines.creditNpr} else 0 end), 0)`,
          })
          .from(journalLines)
          .innerJoin(
            glAccounts,
            and(
              eq(glAccounts.tenantId, journalLines.tenantId),
              eq(glAccounts.organizationId, journalLines.organizationId),
              eq(glAccounts.id, journalLines.glAccountId),
            ),
          )
          .where(
            scoped(scope).where(
              journalLines,
              and(
                eq(journalLines.generation, books.generation),
                isNotNull(journalLines.projectId),
                gte(journalLines.accountingDate, query.from),
                lte(journalLines.accountingDate, query.to),
                ...(query.projectId ? [eq(journalLines.projectId, query.projectId)] : []),
              ),
            ),
          )
          .groupBy(journalLines.projectId);

        const timesheetCostVisible = can(principal, 'project.cost.read').allowed;
        const timesheetSums = timesheetCostVisible
          ? await tx
              .select({
                projectId: timesheetEntries.projectId,
                currency: timesheetEntries.costCurrency,
                amount: sql<string>`sum(${timesheetEntries.computedCost})`,
              })
              .from(timesheetEntries)
              .where(
                scoped(scope).where(
                  timesheetEntries,
                  and(
                    eq(timesheetEntries.status, 'approved'),
                    isNotNull(timesheetEntries.costCurrency),
                    isNotNull(timesheetEntries.computedCost),
                    gte(timesheetEntries.workDate, query.from),
                    lte(timesheetEntries.workDate, query.to),
                    ...(query.projectId ? [eq(timesheetEntries.projectId, query.projectId)] : []),
                  ),
                ),
              )
              .groupBy(timesheetEntries.projectId, timesheetEntries.costCurrency)
              .orderBy(asc(timesheetEntries.costCurrency))
          : [];

        const projectIds = new Set<string>();
        for (const row of ledgerSums) {
          if (row.projectId !== null) projectIds.add(row.projectId);
        }
        for (const row of timesheetSums) projectIds.add(row.projectId);

        const projectRows =
          projectIds.size === 0
            ? []
            : await tx
                .select({ id: projects.id, name: projects.name })
                .from(projects)
                .where(scoped(scope).where(projects, inArray(projects.id, [...projectIds])));
        const ledgerByProject = new Map(
          ledgerSums
            .filter((row): row is typeof row & { projectId: string } => row.projectId !== null)
            .map((row) => [row.projectId, row]),
        );
        const timesheetByProject = new Map<
          string,
          NonNullable<ProjectProfitabilityDto['rows'][number]['timesheetCost']>
        >();
        for (const row of timesheetSums) {
          if (row.currency === null) continue;
          const costs = timesheetByProject.get(row.projectId) ?? [];
          costs.push({ currency: row.currency, amount: row.amount ?? '0.00' });
          timesheetByProject.set(row.projectId, costs);
        }

        const rows = projectRows
          .map(({ id, name }) => {
            const ledger = ledgerByProject.get(id);
            return {
              ...profitabilityRow({
                projectId: id,
                projectName: name,
                revenue: ledger?.revenue ?? '0.00',
                cost: ledger?.cost ?? '0.00',
              }),
              timesheetCost: timesheetCostVisible ? (timesheetByProject.get(id) ?? []) : null,
            };
          })
          .sort(
            (left, right) =>
              left.projectName.localeCompare(right.projectName) ||
              left.projectId.localeCompare(right.projectId),
          );

        const totalRevenueNpr = moneyToString(
          rows.reduce((total, row) => total.plus(parseMoney(row.revenueNpr)), parseMoney('0.00')),
        );
        const totalDirectCostNpr = moneyToString(
          rows.reduce(
            (total, row) => total.plus(parseMoney(row.directCostNpr)),
            parseMoney('0.00'),
          ),
        );
        const totalMarginNpr = moneyToString(
          rows.reduce((total, row) => total.plus(parseMoney(row.marginNpr)), parseMoney('0.00')),
        );
        const exampleCounts = await Promise.all(
          this.examples.sources().map((source) => source.countExample(tx, scope)),
        );

        return {
          from: query.from,
          to: query.to,
          booksState: books.state,
          unpostedEvents: await this.poster.unpostedCount(tx, scope),
          reviewed: exampleCounts.every((count) => count === 0),
          timesheetCostVisible,
          rows,
          totalRevenueNpr,
          totalDirectCostNpr,
          totalMarginNpr,
        };
      },
      READ_ONLY,
    );
  }

  async exportReport(body: ProjectProfitabilityExportBody): Promise<ProjectProfitabilityDto> {
    const dto = await this.report(body);
    const { scope } = this.caller.current();
    await this.statements.recordExport('project_profitability', scope.organizationId, {
      from: body.from,
      to: body.to,
      projectId: body.projectId ?? '',
    });
    return dto;
  }
}
