import type { Currency } from '@bos/contracts';
import {
  approvalRequests,
  invoices,
  openItemBalances,
  opportunities,
  payments,
  projects,
  rptPipeline,
} from '@bos/db';
import { and, eq, gte, inArray, lte, notInArray, sql } from 'drizzle-orm';
import { scopeWhereFor } from '../../platform/authz/authz.service';
import { kathmanduDay } from '../receivables/receivables.rules';
import type { ReportTile } from './report-tile';
import { monthStart, zeroIfEmpty } from './reports.rules';

export const OPEN_PIPELINE_TILE: ReportTile = {
  key: 'open_pipeline',
  label: 'Open pipeline',
  reportKey: 'pipeline',
  order: 10,
  async value(tx, principal) {
    const v = rptPipeline;
    const rows = await tx
      .select({
        currency: sql<Currency>`${v.currency}`,
        value: sql<string>`coalesce(sum(${v.value}), 0)::numeric(18,2)::text`,
      })
      .from(v)
      .where(
        and(
          eq(v.tenantId, principal.tenantId),
          eq(v.organizationId, principal.organizationId),
          notInArray(v.stage, ['won', 'lost']),
          inArray(
            v.opportunityId,
            tx
              .select({ id: opportunities.id })
              .from(opportunities)
              .where(scopeWhereFor(principal, opportunities, 'reports.commercial.read')),
          ),
        ),
      )
      .groupBy(v.currency)
      .orderBy(v.currency);
    return zeroIfEmpty(rows);
  },
};
export const INVOICED_THIS_MONTH_TILE: ReportTile = {
  key: 'invoiced_this_month',
  label: 'Invoiced this month',
  reportKey: 'invoiced_revenue',
  order: 20,
  async value(tx, principal) {
    if (principal.grants.get('invoice.read') !== 'all') return [];
    const today = kathmanduDay(new Date());
    const rows = await tx
      .select({
        currency: invoices.currency,
        value: sql<string>`coalesce(sum(case when ${invoices.kind} = 'credit_note' then -${invoices.total} else ${invoices.total} end), 0)::numeric(18,2)::text`,
      })
      .from(invoices)
      .where(
        and(
          eq(invoices.tenantId, principal.tenantId),
          eq(invoices.organizationId, principal.organizationId),
          eq(invoices.status, 'issued'),
          inArray(invoices.kind, ['tax_invoice', 'credit_note', 'debit_note']),
          gte(invoices.issueDate, monthStart(today)),
          lte(invoices.issueDate, today),
        ),
      )
      .groupBy(invoices.currency)
      .orderBy(invoices.currency);
    return zeroIfEmpty(rows);
  },
};
export const COLLECTED_THIS_MONTH_TILE: ReportTile = {
  key: 'collected_this_month',
  label: 'Collected this month',
  reportKey: 'collections',
  order: 30,
  async value(tx, principal) {
    if (principal.grants.get('payment.read') !== 'all') return [];
    const today = kathmanduDay(new Date());
    const rows = await tx
      .select({
        currency: payments.currency,
        value: sql<string>`coalesce(sum(${payments.amount}), 0)::numeric(18,2)::text`,
      })
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, principal.tenantId),
          eq(payments.organizationId, principal.organizationId),
          eq(payments.status, 'verified'),
          gte(payments.receivedOn, monthStart(today)),
          lte(payments.receivedOn, today),
        ),
      )
      .groupBy(payments.currency)
      .orderBy(payments.currency);
    return zeroIfEmpty(rows);
  },
};
export const OVERDUE_RECEIVABLES_TILE: ReportTile = {
  key: 'overdue_receivables',
  label: 'Overdue receivables',
  reportKey: 'receivables_aging',
  order: 40,
  async value(tx, principal) {
    if (principal.grants.get('ar.read') !== 'all') return [];
    const v = openItemBalances;
    const today = kathmanduDay(new Date());
    const rows = await tx
      .select({
        currency: v.currency,
        value: sql<string>`coalesce(sum(${v.openAmount}), 0)::numeric(18,2)::text`,
      })
      .from(v)
      .where(
        and(
          eq(v.tenantId, principal.tenantId),
          eq(v.organizationId, principal.organizationId),
          eq(v.side, 'receivable'),
          eq(v.direction, 'debit'),
          sql`${v.openAmount} > 0`,
          sql`coalesce(${v.dueDate}, ${v.documentDate}) < ${today}::date`,
        ),
      )
      .groupBy(v.currency)
      .orderBy(v.currency);
    return zeroIfEmpty(rows);
  },
};
export const APPROVALS_WAITING_TILE: ReportTile = {
  key: 'approvals_waiting',
  label: 'Approvals waiting',
  reportKey: 'approval_aging',
  order: 50,
  async value(tx, principal) {
    if (principal.grants.get('reports.commercial.read') !== 'all') return [];
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.tenantId, principal.tenantId),
          eq(approvalRequests.organizationId, principal.organizationId),
          eq(approvalRequests.status, 'pending'),
        ),
      );
    return [{ currency: null, value: String(row!.count) }];
  },
};
export const ACTIVE_PROJECTS_TILE: ReportTile = {
  key: 'active_projects',
  label: 'Active projects',
  reportKey: 'project_status',
  order: 60,
  async value(tx, principal) {
    if (principal.grants.get('project.read') !== 'all') return [];
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(projects)
      .where(
        and(
          eq(projects.tenantId, principal.tenantId),
          eq(projects.organizationId, principal.organizationId),
          eq(projects.status, 'active'),
        ),
      );
    return [{ currency: null, value: String(row!.count) }];
  },
};
export const EXECUTIVE_TILES: readonly ReportTile[] = [
  OPEN_PIPELINE_TILE,
  INVOICED_THIS_MONTH_TILE,
  COLLECTED_THIS_MONTH_TILE,
  OVERDUE_RECEIVABLES_TILE,
  APPROVALS_WAITING_TILE,
  ACTIVE_PROJECTS_TILE,
];
