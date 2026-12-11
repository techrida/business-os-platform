// The six executive tiles of the Reports page (US-132, unit C05), in their ledger order (names/commercial/ui.md 5.3).
// Every sum is done in SQL and grouped by currency: amounts of two currencies are never added.
import type { ReportTileValue } from '@bos/contracts';
import {
  approvalRequests,
  invoices,
  openItemBalances,
  opportunities,
  payments,
  projects,
  rptPipeline,
} from '@bos/db';
import { and, asc, eq, gte, inArray, lte, notInArray, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

import { scopeWhereFor } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import type { DbTransaction } from '../../platform/db/db.module';
import { kathmanduDay } from '../receivables/receivables.rules';
import type { ReportTile } from './report-tile';
import { monthStart, zeroIfEmpty } from './reports.rules';

const sumText = (expression: SQL | AnyPgColumn) =>
  sql<string>`coalesce(sum(${expression}), 0)::numeric(18,2)::text`;

export const OPEN_PIPELINE_TILE: ReportTile = {
  key: 'open_pipeline',
  label: 'Open pipeline',
  reportKey: 'pipeline',
  order: 10,
  async value(tx: DbTransaction, principal: Principal): Promise<ReportTileValue[]> {
    const v = rptPipeline;
    const rows = await tx
      .select({
        currency: v.currency,
        value: sumText(v.value),
      })
      .from(v)
      .where(
        and(
          eq(v.tenantId, principal.tenantId),
          eq(v.organizationId, principal.organizationId),
          inArray(
            v.opportunityId,
            tx
              .select({ id: opportunities.id })
              .from(opportunities)
              .where(
                scopeWhereFor(principal, opportunities, 'reports.commercial.read'),
              ),
          ),
          notInArray(v.stage, ['won', 'lost']),
        ),
      )
      .groupBy(v.currency)
      .orderBy(asc(v.currency));
    // The view's currency column is a bare char(3); the base table checks it against the currency list.
    return zeroIfEmpty(
      rows.map((row) => ({
        currency: row.currency as ReportTileValue['currency'],
        value: row.value,
      })),
    );
  },
};

export const INVOICED_THIS_MONTH_TILE: ReportTile = {
  key: 'invoiced_this_month',
  label: 'Invoiced this month',
  reportKey: 'invoiced_revenue',
  order: 20,
  async value(tx: DbTransaction, principal: Principal): Promise<ReportTileValue[]> {
    if (principal.grants.get('invoice.read') !== 'all') return [];
    const today = kathmanduDay(new Date());
    const signed = sql<string>`case when ${invoices.kind} = 'credit_note' then -${invoices.total} else ${invoices.total} end`;
    const rows = await tx
      .select({ currency: invoices.currency, value: sumText(signed) })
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
      .orderBy(asc(invoices.currency));
    return zeroIfEmpty(rows);
  },
};

export const COLLECTED_THIS_MONTH_TILE: ReportTile = {
  key: 'collected_this_month',
  label: 'Collected this month',
  reportKey: 'collections',
  order: 30,
  async value(tx: DbTransaction, principal: Principal): Promise<ReportTileValue[]> {
    if (principal.grants.get('payment.read') !== 'all') return [];
    const today = kathmanduDay(new Date());
    const rows = await tx
      .select({ currency: payments.currency, value: sumText(payments.amount) })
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
      .orderBy(asc(payments.currency));
    return zeroIfEmpty(rows);
  },
};

export const OVERDUE_RECEIVABLES_TILE: ReportTile = {
  key: 'overdue_receivables',
  label: 'Overdue receivables',
  reportKey: 'receivables_aging',
  order: 40,
  async value(tx: DbTransaction, principal: Principal): Promise<ReportTileValue[]> {
    if (principal.grants.get('ar.read') !== 'all') return [];
    const today = kathmanduDay(new Date());
    const b = openItemBalances;
    const rows = await tx
      .select({ currency: b.currency, value: sumText(b.openAmount) })
      .from(b)
      .where(
        and(
          eq(b.tenantId, principal.tenantId),
          eq(b.organizationId, principal.organizationId),
          eq(b.side, 'receivable'),
          eq(b.direction, 'debit'),
          sql`${b.openAmount} > 0`,
          sql`coalesce(${b.dueDate}, ${b.documentDate}) < ${today}`,
        ),
      )
      .groupBy(b.currency)
      .orderBy(asc(b.currency));
    return zeroIfEmpty(rows);
  },
};

export const APPROVALS_WAITING_TILE: ReportTile = {
  key: 'approvals_waiting',
  label: 'Approvals waiting',
  reportKey: 'approval_aging',
  order: 50,
  async value(tx: DbTransaction, principal: Principal): Promise<ReportTileValue[]> {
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
    return [{ currency: null, value: String(row?.count ?? 0) }];
  },
};

export const ACTIVE_PROJECTS_TILE: ReportTile = {
  key: 'active_projects',
  label: 'Active projects',
  reportKey: 'project_status',
  order: 60,
  async value(tx: DbTransaction, principal: Principal): Promise<ReportTileValue[]> {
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
    return [{ currency: null, value: String(row?.count ?? 0) }];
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
