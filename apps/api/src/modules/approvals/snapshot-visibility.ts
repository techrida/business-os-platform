// What an approval request's frozen snapshot shows its reader (D29): internal cost figures follow the viewer's LIVE
// grants, not the grants of whoever submitted. Only staff holding the matching cost permission may see those keys;
// for everyone else they are ABSENT (null would mean "no cost recorded"). This is an output filter on the response
// only: the stored snapshot, its SHA-256 and every decision rule stay untouched, so what was approved is still
// what was frozen.
import type { ApprovalRequestDto, Permission } from '@bos/contracts';

import { can, type Principal } from '../../platform/authz/can';

// Spelled out here, not imported from the subjects, so the approvals engine does not load their modules
// (the subjects import the engine's types).
const QUOTATION_DOCUMENT_TYPE = 'quotation_version';
const CHANGE_REQUEST_DOCUMENT_TYPE = 'change_request';

interface CostVisibility {
  permission: Permission;
  keys: readonly string[];
}

/** Snapshot keys that hold an internal cost or margin figure, and their live read permission, by document type. */
const COST_VISIBILITY_BY_DOCUMENT_TYPE: ReadonlyMap<string, CostVisibility> = new Map([
  [
    QUOTATION_DOCUMENT_TYPE,
    { permission: 'quotation.cost.read', keys: ['marginPct', 'internalCostTotal'] },
  ],
  [
    CHANGE_REQUEST_DOCUMENT_TYPE,
    { permission: 'project.cost.read', keys: ['internalCostImpactNpr', 'marginImpactPct'] },
  ],
]);

/** Snapshot without the cost keys of its document type. Pure: a copy, or the same value when nothing is removed. */
export function withoutCostKeys(documentType: string, snapshot: unknown): unknown {
  const keys = COST_VISIBILITY_BY_DOCUMENT_TYPE.get(documentType)?.keys;
  if (keys === undefined || typeof snapshot !== 'object' || snapshot === null) return snapshot;
  if (Array.isArray(snapshot)) return snapshot;
  const object = snapshot as Record<string, unknown>;
  if (!keys.some((key) => key in object)) return snapshot;
  return Object.fromEntries(Object.entries(object).filter(([key]) => !keys.includes(key)));
}

/** Request as p may see it: unchanged with its matching staff permission, otherwise without cost figures. */
export function requestVisibleTo(p: Principal, request: ApprovalRequestDto): ApprovalRequestDto {
  const visibility = COST_VISIBILITY_BY_DOCUMENT_TYPE.get(request.documentType);
  if (
    visibility === undefined ||
    (p.orgKind === 'staff' && can(p, visibility.permission).allowed)
  ) {
    return request;
  }
  const snapshot = withoutCostKeys(request.documentType, request.snapshot);
  return snapshot === request.snapshot ? request : { ...request, snapshot };
}
