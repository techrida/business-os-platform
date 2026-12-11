import {
  APPROVAL_AGE_BANDS,
  APPROVAL_AGE_BAND_LABELS,
  ROLE_KEYS,
  type ApprovalAgeBand,
  type ReportColumn,
  type RoleKey,
} from '@bos/contracts';
import { rptApprovalAging } from '@bos/db';
import Decimal from 'decimal.js';
import { and, asc, desc, eq, sql, type SQL } from 'drizzle-orm';

import type { Principal } from '../../../platform/authz/principal';
import { roleLabel } from '../../access-settings/access-catalogue';
import { kathmanduDay } from '../../receivables/receivables.rules';
import type { ReportDefinition } from '../report-definition';

export function approvalAgeBand(hoursWaiting: string): ApprovalAgeBand {
  const h = new Decimal(hoursWaiting);
  return h.lt(24) ? 'under_24h' : h.lt(72) ? 'h24_72' : 'over_72h';
}
function approvalReach(principal: Principal): SQL | undefined {
  const scope = principal.grants.get('reports.commercial.read');
  if (scope === 'all') return undefined;
  if (scope === 'own' || scope === 'department')
    return eq(rptApprovalAging.requesterUserId, principal.userId);
  return sql`false`;
}
const COLUMNS: readonly ReportColumn[] = [
  { key: 'document', label: 'Document', kind: 'text' },
  { key: 'documentType', label: 'Type', kind: 'text' },
  { key: 'waitingOn', label: 'Waiting on', kind: 'text' },
  { key: 'waitingSince', label: 'Waiting since', kind: 'date' },
  { key: 'hoursWaiting', label: 'Hours waiting', kind: 'number' },
  { key: 'band', label: 'Age', kind: 'text' },
  { key: 'amountNpr', label: 'Amount (NPR)', kind: 'money' },
];
export const APPROVAL_AGING_REPORT: ReportDefinition = {
  key: 'approval_aging',
  title: 'Approvals waiting',
  group: 'commercial',
  permission: 'reports.commercial.read',
  groupByValues: [],
  csvColumns: COLUMNS,
  definition:
    "Approval requests still waiting for a decision, by how long the current step has waited: under 24 hours, 24 to 72 hours, or over 72 hours. From and To filter on the day the step started waiting; Owner is the person who submitted the request. Source and Currency do not apply. Amounts are the request's NPR value when it has one.",
  async run(tx, principal, filters) {
    const v = rptApprovalAging;
    const found = await tx
      .select()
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
    const rows = found.map((row) => ({
      document: row.documentNumber,
      documentType: row.documentType.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase()),
      waitingOn:
        row.targetKind === 'role' && (ROLE_KEYS as readonly string[]).includes(row.target)
          ? roleLabel(row.target as RoleKey)
          : row.target,
      waitingSince: kathmanduDay(row.waitingSince),
      hoursWaiting: row.hoursWaiting,
      band: APPROVAL_AGE_BAND_LABELS[approvalAgeBand(row.hoursWaiting)],
      amountNpr: row.amountNpr,
      currency: 'NPR',
    }));
    return {
      key: this.key,
      title: this.title,
      definition: this.definition,
      columns: [...COLUMNS],
      rows,
      rowCount: rows.length,
      series: [
        {
          key: 'count',
          label: 'Requests',
          currency: null,
          points: APPROVAL_AGE_BANDS.map((band) => ({
            x: APPROVAL_AGE_BAND_LABELS[band],
            y: String(found.filter((row) => approvalAgeBand(row.hoursWaiting) === band).length),
            href: null,
          })),
        },
      ],
    };
  },
};
