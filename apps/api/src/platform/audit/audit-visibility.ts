// The one function every audit read path returns through (5e condition on X-S01): first People's deny filter
// (H01), then the cost-figure filter (D29), then the export receipts whose filters name a People record type.
// Neither H01 nor D29 filter is replaced or changed here.
import type { AuditEventDto, Permission } from '@bos/contracts';

import { can } from '../authz/can';
import type { Principal } from '../authz/principal';
import { eventsVisibleTo } from './cost-redaction';
import {
  type DocumentAuditVisibility,
  NO_DOCUMENT_AUDIT_VISIBILITY,
} from './people-audit-documents';
import {
  APPROVAL_LINKED_ENTITY_TYPES,
  type ApprovalDocumentTypes,
  NO_APPROVAL_DOCUMENT_TYPES,
  NO_PEOPLE_AUDIT_REACH,
  PEOPLE_AUDIT_RECORD_TYPES,
  PEOPLE_AUDIT_RULES,
  peopleEventsVisibleTo,
  type PeopleAuditReach,
} from './people-redaction';

/** The two receipts of an export: the `audit.export` event and the `app.audit_exports` trigger row. */
const EXPORT_RECEIPT_TYPES: ReadonlySet<string> = new Set(['audit_export', 'audit_exports']);

/** Entity types whose events are classified through an approval request's document type. */
const APPROVAL_TYPES: ReadonlySet<string> = new Set([
  ...APPROVAL_LINKED_ENTITY_TYPES,
  'approval_requests',
]);

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function mayReadAll(p: Principal | undefined, permission: Permission): boolean {
  if (p === undefined || p.orgKind !== 'staff') return false;
  const decision = can(p, permission);
  return decision.allowed && decision.scope === 'all';
}

/** The record types an export receipt's filters name: `filters.entityType` and the table part of `filters.action`. */
function filterTypesOf(event: AuditEventDto): string[] {
  const types: string[] = [];
  for (const image of [event.before, event.after]) {
    if (!isObject(image) || !isObject(image['filters'])) continue;
    const { entityType, action } = image['filters'];
    if (typeof entityType === 'string') types.push(entityType);
    if (typeof action === 'string') types.push(action.split('.')[0] ?? action);
  }
  return types;
}

/**
 * Whether `principal` may learn that rows of `type` exist. Fails closed: a People type with no rule is nobody's,
 * and an approval type (its document type is not in the filters) needs every People rule.
 */
function mayKnowOf(principal: Principal | undefined, type: string): boolean {
  if (APPROVAL_TYPES.has(type)) {
    return [...PEOPLE_AUDIT_RULES.values()].every((r) => mayReadAll(principal, r.readPermission));
  }
  const rule = PEOPLE_AUDIT_RULES.get(type);
  if (rule !== undefined) return mayReadAll(principal, rule.readPermission);
  return !PEOPLE_AUDIT_RECORD_TYPES.has(type);
}

export function visibleAuditEvents(
  principal: Principal | undefined,
  events: readonly AuditEventDto[],
  approvalTypes: ApprovalDocumentTypes = NO_APPROVAL_DOCUMENT_TYPES,
  reach: PeopleAuditReach = NO_PEOPLE_AUDIT_REACH,
  documentVisibility: DocumentAuditVisibility = NO_DOCUMENT_AUDIT_VISIBILITY,
): AuditEventDto[] {
  const people = peopleEventsVisibleTo(principal, events, approvalTypes, reach, documentVisibility);
  return eventsVisibleTo(principal, people).filter(
    (event) =>
      !EXPORT_RECEIPT_TYPES.has(event.entityType) ||
      filterTypesOf(event).every((type) => mayKnowOf(principal, type)),
  );
}
