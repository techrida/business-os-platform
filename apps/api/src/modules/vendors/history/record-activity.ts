import { RECORD_ACTIVITY_LIMIT, type AuditEventDto, type RecordActivityRow } from '@bos/contracts';
import type { AuditService } from '../../../platform/audit/audit.service';
import type { TxScope } from '../../../platform/db/tx';

export const ACTIVITY_PREFIXES: readonly string[] = ['procurement.', 'vendor.'];

const ACTIVITY_LABELS: Readonly<Record<string, string>> = {
  'procurement.pr.created': 'Request created',
  'procurement.pr.updated': 'Request edited',
  'procurement.pr.submitted': 'Sent for approval',
  'procurement.pr.cancelled': 'Request cancelled',
  'procurement.po.issued': 'Order issued',
  'procurement.po.amendment_submitted': 'Amendment sent for approval',
  'procurement.po.amended': 'Order amended',
  'procurement.po.vendor_change_submitted': 'Change of vendor sent for approval',
  'procurement.po.vendor_changed': 'Vendor changed',
  'procurement.po.recreated': 'Order recreated',
  'procurement.po.cancelled': 'Order cancelled',
  'procurement.po.short_closed': 'Order short-closed',
  'vendor.kind_country_changed': 'Kind or country changed',
  'vendor.kyb_reset': 'Verification restarted',
  'vendor.kyc_submitted': 'Sent for verification',
  'vendor.created_with_same_name': 'Created with the same name as another vendor',
  'vendor.approved': 'Approved',
  'vendor.suspended': 'Suspended',
  'vendor.blocked': 'Blocked',
  'vendor.archived': 'Archived',
};

export function activityLabel(action: string): string {
  const label = ACTIVITY_LABELS[action];
  if (label !== undefined) return label;
  const tail = action.slice(action.lastIndexOf('.') + 1).replaceAll('_', ' ');
  return tail === '' ? tail : `${tail[0]?.toUpperCase()}${tail.slice(1)}`;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function activityDetail(action: string, before: unknown, after: unknown): string | null {
  if (action !== 'vendor.kind_country_changed' || !isObject(before) || !isObject(after)) {
    return null;
  }
  const parts: string[] = [];
  if (before.kind !== after.kind) {
    parts.push(`Kind: ${String(before.kind)} to ${String(after.kind)}`);
  }
  if (before.country !== after.country) {
    parts.push(`Country: ${String(before.country)} to ${String(after.country)}`);
  }
  return parts.length === 0 ? null : parts.join('; ');
}

export function toActivityRows(events: readonly AuditEventDto[]): RecordActivityRow[] {
  return events
    .filter((event) => ACTIVITY_PREFIXES.some((prefix) => event.action.startsWith(prefix)))
    .slice(0, RECORD_ACTIVITY_LIMIT)
    .map((event) => ({
      id: event.id,
      occurredAt: event.occurredAt,
      actorName: event.actorDisplayName ?? null,
      label: activityLabel(event.action),
      detail: activityDetail(event.action, event.before, event.after),
    }));
}

export async function recordActivity(
  audit: AuditService,
  scope: TxScope,
  entityType: string,
  entityId: string,
): Promise<RecordActivityRow[]> {
  const events = await audit.list(scope, { entityType, entityId, limit: 200, order: 'desc' });
  return toActivityRows(events);
}
