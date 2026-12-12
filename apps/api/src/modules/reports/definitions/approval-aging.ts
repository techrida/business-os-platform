// The approvals-waiting report: pending approval requests by how long their current step has waited.
import {
  APPROVAL_AGE_BANDS,
  APPROVAL_AGE_BAND_LABELS,
  ROLE_KEYS,
  type ApprovalAgeBand,
  type ReportColumn,
  type RoleKey,
} from '@bos/contracts';
import { rptApprovalAging } from '@bos/db';
import { and, asc, desc, eq, type SQL, sql } from 'drizzle-orm';
import Decimal from 'decimal.js';

import { roleLabel } from '../../access-settings/access-catalogue';
import type { Principal } from '../../../platform/authz/principal';
import { kathmanduDay } from '../../receivables/receivables.rules';
import type { ReportDefinition } from '../report-definition';

const COLUMNS: readonly ReportColumn[] = [
  { key: 'document', label: 'Document', kind: 'text' },
  { key: 'documentType', label: 'Type', kind: 'text' },
  { key: 'waitingOn', label: 'Waiting on', kind: 'text' },
  { key: 'waitingSince', label: 'Waiting since', kind: 'date' },
  { key: 'hoursWaiting', label: 'Hours waiting', kind: 'number' },
  { key: 'band', label: 'Age', kind: 'text' },
  { key: 'amountNpr', label: 'Amount (NPR)', kind: 'money' },
];

/**
 * `approval_requests` has no owner or department column, so an `own` or `department` grant reaches only the
 * requests the caller submitted. `all` sees the entity's pending requests; anything else matches none.
 */
function approvalReach(principal: Principal): SQL | undefined {
  const scope = principal.grants.get('reports.commercial.read');
  if (scope === 'all') return undefined;
  if (scope === 'own' || scope === 'department') {
    return eq(rptApprovalAging.requesterUserId, principal.userId);
  }
  return sql`false`;
}

/** Under 24 hours, 24 to 72 hours, or over 72 hours; exactly 24.00 and 72.00 take the higher band. */
export function approvalAgeBand(hoursWaiting: string): ApprovalAgeBand {
  const h = new Decimal(hoursWaiting);
  if (h.lt(24)) return 'under_24h';
  if (h.lt(72)) return 'h24_72';
  return 'over_72h';
}

/** `quotation_version` as `Quotation version`: words for the type, first letter upper case. */
function typeLabel(documentType: string): string {
  const text = documentType.replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export const APPROVAL_AGING_REPORT: ReportDefinition = {
  key: 'approval_aging',
  title: 'Approvals waiting',
  group: 'commercial',
  permission: 'reports.commercial.read',
  groupByValues: [],
  definition:
    "Approval requests still waiting for a decision, by how long the current step has waited: under 24 hours, 24 to 72 hours, or over 72 hours. From and To filter on the day the step started waiting; Owner is the person who submitted the request. Source and Currency do not apply. Amounts are the request's NPR value when it has one.",
  csvColumns: COLUMNS,
  async run(tx, principal, filters) {
    const v = rptApprovalAging;
    const found = await tx
      .select({
        requestId: v.requestId,
        documentType: v.documentType,
        documentNumber: v.documentNumber,
        targetKind: v.targetKind,
        target: v.target,
        waitingSince: v.waitingSince,
        hoursWaiting: v.hoursWaiting,
        amountNpr: v.amountNpr,
      })
      .from(v)
      .where(
        and(
          eq(v.tenantId, principal.tenantId),
          eq(v.organizationId, principal.organizationId),
          approvalReach(principal),
          filters.owner === undefined ? undefined : eq(v.requesterUserId, filters.owner),
          filters.from === undefined
            ? undefined
            : sql`(${v.waitingSince} AT TIME ZONE 'Asia/Kathmandu')::date >= ${filters.from}::date`,
          filters.to === undefined
            ? undefined
            : sql`(${v.waitingSince} AT TIME ZONE 'Asia/Kathmandu')::date <= ${filters.to}::date`,
        ),
      )
      .orderBy(desc(v.hoursWaiting), asc(v.requestId));

    const rows = found.map((row) => {
      const band = approvalAgeBand(row.hoursWaiting);
      const waitingOn =
        row.targetKind === 'role' && (ROLE_KEYS as readonly string[]).includes(row.target)
          ? roleLabel(row.target as RoleKey)
          : row.target;
      return {
        document: row.documentNumber,
        documentType: typeLabel(row.documentType),
        waitingOn,
        waitingSince: kathmanduDay(row.waitingSince),
        hoursWaiting: row.hoursWaiting,
        band: APPROVAL_AGE_BAND_LABELS[band],
        amountNpr: row.amountNpr,
        // Not a column: ReportView reads it to format the money cell (C03's row shape).
        currency: 'NPR',
      };
    });

    const counts = new Map<ApprovalAgeBand, number>(APPROVAL_AGE_BANDS.map((band) => [band, 0]));
    for (const row of found) {
      const band = approvalAgeBand(row.hoursWaiting);
      counts.set(band, (counts.get(band) ?? 0) + 1);
    }
    const series = [
      {
        key: 'count',
        label: 'Requests',
        currency: null,
        points: APPROVAL_AGE_BANDS.map((band) => ({
          x: APPROVAL_AGE_BAND_LABELS[band],
          y: String(counts.get(band) ?? 0),
          href: null,
        })),
      },
    ];

    return {
      key: APPROVAL_AGING_REPORT.key,
      title: APPROVAL_AGING_REPORT.title,
      definition: APPROVAL_AGING_REPORT.definition,
      columns: [...COLUMNS],
      rows,
      series,
      rowCount: rows.length,
    };
  },
};
