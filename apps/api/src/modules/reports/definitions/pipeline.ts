// The pipeline report: open deals by stage or by owner, counted and valued per currency, over rpt_pipeline.
import {
  OPPORTUNITY_STAGES,
  type OpportunityStage,
  type ReportColumn,
  type ReportFilters,
  STAGE_CATALOGUE,
} from '@bos/contracts';
import { opportunities, rptPipeline, users } from '@bos/db';
import { and, eq, gte, inArray, lte, notInArray, sql } from 'drizzle-orm';

import { scopeWhereFor } from '../../../platform/authz/authz.service';
import type { Principal } from '../../../platform/authz/principal';
import type { DbTransaction } from '../../../platform/db/db.module';
import type { ReportDefinition } from '../report-definition';
import { seriesByCurrency } from '../reports.rules';

const COLUMNS: readonly ReportColumn[] = [
  { key: 'group', label: 'Stage', kind: 'text' },
  { key: 'currency', label: 'Currency', kind: 'text' },
  { key: 'count', label: 'Deals', kind: 'number' },
  { key: 'value', label: 'Value', kind: 'money' },
];

/** `2026-11-17` to `2026-11-01`: the view keeps the expected close as the first day of its month. */
const monthStart = (day: string) => `${day.slice(0, 7)}-01`;

const stageLabel = (stage: string) =>
  STAGE_CATALOGUE.find((s) => s.recordKind === 'opportunity' && s.code === stage)?.label ?? stage;

const stageOrder = (stage: OpportunityStage) => OPPORTUNITY_STAGES.indexOf(stage);

interface PipelineRow {
  group: string;
  currency: string;
  count: number;
  value: string;
  href: string | null;
}

function whereFor(tx: DbTransaction, principal: Principal, filters: ReportFilters) {
  const v = rptPipeline;
  return and(
    inArray(
      v.opportunityId,
      tx
        .select({ id: opportunities.id })
        .from(opportunities)
        .where(scopeWhereFor(principal, opportunities, 'reports.commercial.read')),
    ),
    eq(v.tenantId, principal.tenantId),
    eq(v.organizationId, principal.organizationId),
    notInArray(v.stage, ['won', 'lost']),
    filters.from === undefined ? undefined : gte(v.expectedCloseMonth, monthStart(filters.from)),
    filters.to === undefined ? undefined : lte(v.expectedCloseMonth, monthStart(filters.to)),
    filters.owner === undefined ? undefined : eq(v.ownerUserId, filters.owner),
    filters.source === undefined ? undefined : sql`${v.source} = ${filters.source}`,
    filters.currency === undefined ? undefined : eq(v.currency, filters.currency),
  );
}

const count = sql<number>`count(*)::int`;
const value = sql<string>`coalesce(sum(${rptPipeline.value}), 0)::numeric(18,2)::text`;

async function byStage(
  tx: DbTransaction,
  principal: Principal,
  filters: ReportFilters,
): Promise<PipelineRow[]> {
  const v = rptPipeline;
  const found = await tx
    .select({ stage: v.stage, currency: v.currency, count, value })
    .from(v)
    .where(whereFor(tx, principal, filters))
    .groupBy(v.stage, v.currency);
  const ownerParam = filters.owner === undefined ? '' : `&owner=${filters.owner}`;
  return found
    .sort(
      (a, b) => stageOrder(a.stage) - stageOrder(b.stage) || a.currency.localeCompare(b.currency),
    )
    .map((r) => ({
      group: stageLabel(r.stage),
      currency: r.currency,
      count: r.count,
      value: r.value,
      href: `/opportunities?stage=${r.stage}${ownerParam}`,
    }));
}

async function byOwner(
  tx: DbTransaction,
  principal: Principal,
  filters: ReportFilters,
): Promise<PipelineRow[]> {
  const v = rptPipeline;
  const found = await tx
    .select({
      ownerUserId: v.ownerUserId,
      ownerName: users.displayName,
      ownerEmail: users.email,
      currency: v.currency,
      count,
      value,
    })
    .from(v)
    .leftJoin(users, and(eq(users.tenantId, v.tenantId), eq(users.id, v.ownerUserId)))
    .where(whereFor(tx, principal, filters))
    .groupBy(v.ownerUserId, users.displayName, users.email, v.currency);
  const baseName = (r: (typeof found)[number]) =>
    r.ownerUserId === null ? 'No owner' : r.ownerName?.trim() || 'Unnamed user';
  // The label is the chart's category: two owners who share a name get their email (or a short id) added, so
  // neither one's bar, amount or link is merged into the other's.
  const idsByName = new Map<string, Set<string | null>>();
  for (const r of found) {
    const ids = idsByName.get(baseName(r)) ?? new Set<string | null>();
    ids.add(r.ownerUserId);
    idsByName.set(baseName(r), ids);
  }
  const nameOf = (r: (typeof found)[number]) => {
    const name = baseName(r);
    if (r.ownerUserId === null || (idsByName.get(name)?.size ?? 0) < 2) return name;
    return `${name} (${r.ownerEmail?.trim() || r.ownerUserId.slice(0, 8)})`;
  };
  return found
    .sort(
      (a, b) =>
        Number(a.ownerUserId === null) - Number(b.ownerUserId === null) ||
        nameOf(a).localeCompare(nameOf(b)) ||
        a.currency.localeCompare(b.currency),
    )
    .map((r) => ({
      group: nameOf(r),
      currency: r.currency,
      count: r.count,
      value: r.value,
      href: r.ownerUserId === null ? null : `/opportunities?owner=${r.ownerUserId}`,
    }));
}

export const PIPELINE_REPORT: ReportDefinition = {
  key: 'pipeline',
  title: 'Pipeline',
  definition:
    'Open deals (every stage except Won and Lost) by stage or by owner, with their count and value in each currency. From and To filter on the expected close month; Source is the source of the lead the deal came from.',
  group: 'commercial',
  permission: 'reports.commercial.read',
  groupByValues: ['stage', 'owner'],
  csvColumns: COLUMNS,
  async run(tx, principal, filters) {
    const by = filters.groupBy ?? 'stage';
    const found =
      by === 'owner'
        ? await byOwner(tx, principal, filters)
        : await byStage(tx, principal, filters);
    const rows = found.map(({ group, currency, count, value }) => ({
      group,
      currency,
      count,
      value,
    }));
    return {
      key: PIPELINE_REPORT.key,
      title: PIPELINE_REPORT.title,
      definition: PIPELINE_REPORT.definition,
      columns:
        by === 'owner' ? [{ ...COLUMNS[0]!, label: 'Owner' }, ...COLUMNS.slice(1)] : [...COLUMNS],
      rows,
      series: seriesByCurrency(
        found,
        (r) => r.group,
        (r) => r.value,
        (r) => r.href,
      ),
      rowCount: rows.length,
    };
  },
};
