// Linked file ownership on the audit trail (P7 unit H07): a kernel `documents` / `document_versions` event carries
// the file's owner only as a link, so the People audit filter cannot classify it from the row image alone. This
// helper positively resolves that link inside the caller's transaction and decides visibility per event, before the
// existing People and cost filters run. H04 owns the common plumbing; this module stays independent of
// people-redaction.ts so neither file imports the other.
//
// Rules:
// - A trigger image (`documents`, `document_versions`) and a service event (`document`, `document_version`) are all
//   classified through the actual scoped kernel row, never through the audit text alone.
// - Every present before/after image is evaluated, so a before image that claimed another owner cannot be trusted
//   away by the current owner.
// - `employee_document` files (and their version filenames) need `employee.document.restricted.read` at `all` on
//   the employee's real resource. Read or write grants, `own` and team reach never substitute.
// - `attendance_checkin` files (and their version filenames) need `attendance.location.read` at `all`, and the
//   check-in must point back to that exact document. Own and team reach never substitute.
// - A known non-People owner stays visible as before, but only once its scoped kernel row or version-to-document
//   link resolves. An unknown owner type, a recognized People owner type without a rule here, or any malformed,
//   missing or foreign link fails closed.
import type { AuditEventDto, Permission } from '@bos/contracts';
import {
  attendanceCheckins,
  documents,
  documentVersions,
  employeeDocuments,
  employees,
  expenseClaims,
  leaveRequests,
  scoped,
  travelAdvances,
} from '@bos/db';
import { and, eq, inArray } from 'drizzle-orm';

import { can } from '../authz/can';
import type { Principal, ResourceRef } from '../authz/principal';
import type { DbTransaction } from '../db/db.module';
import type { TxScope } from '../db/tx';

/** Per event id: may the caller learn this document-linked event? Missing means no. */
export type DocumentAuditVisibility = ReadonlyMap<string, boolean>;

/** No lookup done: candidate events are withheld (fail closed). */
export const NO_DOCUMENT_AUDIT_VISIBILITY: DocumentAuditVisibility = new Map();

/** The four entity families whose events name a kernel document only by a link. */
const DOCUMENT_AUDIT_ENTITY_TYPES: ReadonlySet<string> = new Set([
  'documents',
  'document_versions',
  'document',
  'document_version',
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The owner-type shape the documents contract accepts (`packages/contracts/src/documents.ts`). */
const OWNER_TYPE = /^[a-z][a-z0-9_]{0,63}$/;

const EMPLOYEE_DOCUMENT_OWNER_TYPE = 'employee_document';
const RESTRICTED_READ: Permission = 'employee.document.restricted.read';
const ATTENDANCE_CHECKIN_OWNER_TYPE = 'attendance_checkin';
const CHECKIN_LOCATION_READ: Permission = 'attendance.location.read';

/**
 * Kernel document owner types owned by no People-lane record. Their events keep the audit trail's existing rule
 * (any staff audit reader), but only after the actual scoped document row or version link resolves. Keep in step
 * with the owner policies registered in `apps/api/src/modules`; a new owner type is added here when it ships.
 */
const KNOWN_NON_PEOPLE_OWNER_TYPES: ReadonlySet<string> = new Set([
  'change_request',
  'contract_version',
  'customer_logo',
  'entity_logo',
  'entity_logo_on_dark',
  'entity_logo_on_light',
  'evidence',
  'invoice',
  'payment',
  'payment_intake',
  'payout',
  'pm_work_item',
  'project_shared_document',
  'purchase_order_acknowledgement',
  'purchase_order_version',
  'purchase_request',
  'quotation',
  'quotation_version',
  'record_comment',
  'rfq',
  'test_memo',
  'uat_package',
  'user_avatar',
  'vendor_bank_account',
  'vendor_bill_intake',
  'vendor_logo',
  'vendor_portal_intake',
  'verification_case',
]);

/**
 * Kernel document owner types that belong to a People-lane record and have no visibility rule here. They are
 * recognized, so they are never treated as an unrelated owner and are denied (classification gap reported back;
 * a later unit supplies the rule).
 */
interface OwnerIdentity {
  ownerType: string;
  ownerId: string;
}

interface DocumentRow {
  id: string;
  ownerType: string;
  ownerId: string;
}

interface VersionRow {
  id: string;
  documentId: string;
}

interface EmployeeDocumentRow {
  id: string;
  employeeId: string;
  documentId: string;
}

interface EmployeeRow {
  id: string;
  userId: string | null;
  tenantId: string;
  organizationId: string;
}

interface ExpenseClaimRow {
  id: string;
  employeeId: string;
  tenantId: string;
  organizationId: string;
  userId: string | null;
}

interface AttendanceCheckinRow {
  id: string;
  tenantId: string;
  organizationId: string;
  photoDocumentId: string | null;
}

interface LeaveRequestOwnerRow {
  id: string;
  tenantId: string;
  organizationId: string;
  employeeUserId: string | null;
}

interface VisibilityContext {
  scope: TxScope;
  principal: Principal;
  documents: ReadonlyMap<string, DocumentRow>;
  versions: ReadonlyMap<string, VersionRow>;
  employeeDocuments: ReadonlyMap<string, EmployeeDocumentRow>;
  employees: ReadonlyMap<string, EmployeeRow>;
  expenseClaims: ReadonlyMap<string, ExpenseClaimRow>;
  travelAdvances: ReadonlyMap<string, ExpenseClaimRow>;
  attendanceCheckins: ReadonlyMap<string, AttendanceCheckinRow>;
  leaveRequests: ReadonlyMap<string, LeaveRequestOwnerRow>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function presentSides(event: Pick<AuditEventDto, 'before' | 'after'>): unknown[] {
  return [event.before, event.after].filter((side) => side !== null && side !== undefined);
}

/** The event's own tenant and entity must be the ones the read was made in. */
function eventInScope(event: Pick<AuditEventDto, 'tenantId' | 'organizationId'>, scope: TxScope) {
  return event.tenantId === scope.tenantId && event.organizationId === scope.organizationId;
}

/** A staff principal acting for exactly the read's tenant and entity; anything else gets no document event. */
function staffAt(principal: Principal | undefined, scope: TxScope): principal is Principal {
  return (
    principal !== undefined &&
    principal.orgKind === 'staff' &&
    principal.status === 'active' &&
    principal.tenantId === scope.tenantId &&
    principal.organizationId === scope.organizationId
  );
}

/** The owner pair of a trigger row image (`owner_type`, `owner_id`). `null` means present but malformed. */
function imageOwner(side: Record<string, unknown>): OwnerIdentity | undefined | null {
  const hasType = 'owner_type' in side;
  const hasId = 'owner_id' in side;
  if (!hasType && !hasId) return undefined;
  const ownerType = side['owner_type'];
  const ownerId = side['owner_id'];
  if (
    typeof ownerType !== 'string' ||
    !OWNER_TYPE.test(ownerType) ||
    typeof ownerId !== 'string' ||
    !UUID.test(ownerId)
  ) {
    return null;
  }
  return { ownerType, ownerId };
}

/** The owner pair of a service event's metadata (`ownerType`, `ownerId`). `null` means malformed. */
function metaOwner(meta: Record<string, unknown>): OwnerIdentity | undefined | null {
  const hasType = 'ownerType' in meta;
  const hasId = 'ownerId' in meta;
  if (!hasType && !hasId) return undefined;
  const ownerType = meta['ownerType'];
  const ownerId = meta['ownerId'];
  if (
    typeof ownerType !== 'string' ||
    !OWNER_TYPE.test(ownerType) ||
    typeof ownerId !== 'string' ||
    !UUID.test(ownerId)
  ) {
    return null;
  }
  return { ownerType, ownerId };
}

/**
 * Every owner identity a service event names in its meta or its present before/after sides. All must agree.
 * `undefined` when it names none, `null` when any is malformed or the identities disagree.
 */
function claimedIdentity(event: AuditEventDto): OwnerIdentity | undefined | null {
  const found: OwnerIdentity[] = [];
  const add = (identity: OwnerIdentity | undefined | null): boolean => {
    if (identity === null) return false;
    if (identity !== undefined) found.push(identity);
    return true;
  };

  if (event.meta !== null && event.meta !== undefined) {
    if (!isObject(event.meta)) return null;
    if (!add(metaOwner(event.meta))) return null;
  }
  for (const side of [event.before, event.after]) {
    if (side === null || side === undefined) continue;
    if (!isObject(side)) return null;
    const snake = imageOwner(side);
    const camel = metaOwner(side);
    if (snake === null || camel === null) return null;
    if (
      snake !== undefined &&
      camel !== undefined &&
      (snake.ownerType !== camel.ownerType || snake.ownerId !== camel.ownerId)
    ) {
      return null;
    }
    if (!add(snake ?? camel)) return null;
  }

  const first = found[0];
  if (first === undefined) return undefined;
  return found.every((v) => v.ownerType === first.ownerType && v.ownerId === first.ownerId)
    ? first
    : null;
}

/** Tolerant collector for the lookup phase: every well-formed owner identity an event names. */
function nameableOwners(event: AuditEventDto): OwnerIdentity[] {
  const owners: OwnerIdentity[] = [];
  const add = (ownerType: unknown, ownerId: unknown) => {
    if (
      typeof ownerType === 'string' &&
      OWNER_TYPE.test(ownerType) &&
      typeof ownerId === 'string' &&
      UUID.test(ownerId)
    ) {
      owners.push({ ownerType, ownerId });
    }
  };
  for (const side of [event.before, event.after]) {
    if (!isObject(side)) continue;
    add(side['owner_type'], side['owner_id']);
    add(side['ownerType'], side['ownerId']);
  }
  if (isObject(event.meta)) add(event.meta['ownerType'], event.meta['ownerId']);
  return owners;
}

function documentVisible(documentId: string, context: VisibilityContext): boolean {
  const document = context.documents.get(documentId);
  return document !== undefined && ownerVisible(document, context, document.id);
}

/**
 * Whether the caller may learn an event of this exact owner. Employee files need the restricted read at `all`
 * against the employee's real resource; a recognized but unclassified People owner and an unknown owner deny.
 */
function ownerVisible(
  owner: OwnerIdentity,
  context: VisibilityContext,
  kernelDocumentId: string,
): boolean {
  if (owner.ownerType === EMPLOYEE_DOCUMENT_OWNER_TYPE) {
    const employeeDocument = context.employeeDocuments.get(owner.ownerId);
    if (
      employeeDocument === undefined ||
      employeeDocument.documentId.toLowerCase() !== kernelDocumentId.toLowerCase()
    )
      return false;
    const employee = context.employees.get(employeeDocument.employeeId);
    if (employee === undefined) return false;
    return canReadEmployee(employee, context);
  }
  if (owner.ownerType === 'expense_claim') {
    const claim = context.expenseClaims.get(owner.ownerId);
    if (claim === undefined || !can(context.principal, 'audit.read').allowed) return false;
    return can(context.principal, 'expense.read', {
      tenantId: claim.tenantId,
      organizationId: claim.organizationId,
      ownerUserId: claim.userId ?? null,
    }).allowed;
  }
  if (owner.ownerType === 'travel_advance') {
    const advance = context.travelAdvances.get(owner.ownerId);
    if (advance === undefined || !can(context.principal, 'audit.read').allowed) return false;
    return can(context.principal, 'expense.read', {
      tenantId: advance.tenantId,
      organizationId: advance.organizationId,
      ownerUserId: advance.userId ?? null,
    }).allowed;
  }
  if (owner.ownerType === ATTENDANCE_CHECKIN_OWNER_TYPE) {
    const checkin = context.attendanceCheckins.get(owner.ownerId);
    if (
      checkin === undefined ||
      checkin.tenantId !== context.scope.tenantId ||
      checkin.organizationId !== context.scope.organizationId ||
      checkin.photoDocumentId?.toLowerCase() !== kernelDocumentId.toLowerCase()
    ) {
      return false;
    }
    const decision = can(context.principal, CHECKIN_LOCATION_READ);
    return decision.allowed && decision.scope === 'all';
  }
  if (owner.ownerType === 'leave_request') {
    const request = context.leaveRequests.get(owner.ownerId);
    if (request === undefined) return false;
    const decision = can(context.principal, 'leave.sensitive.read', {
      tenantId: request.tenantId,
      organizationId: request.organizationId,
      ownerUserId: request.employeeUserId,
    });
    return decision.allowed && decision.scope === 'all';
  }
  return KNOWN_NON_PEOPLE_OWNER_TYPES.has(owner.ownerType);
}

/** The H01 audit privacy for employee files: the restricted read at `all` on the employee resource. */
function canReadEmployee(employee: EmployeeRow, context: VisibilityContext): boolean {
  const ref: ResourceRef = {
    tenantId: employee.tenantId,
    organizationId: employee.organizationId,
    ownerUserId: employee.userId,
  };
  const decision = can(context.principal, RESTRICTED_READ, ref);
  return decision.allowed && decision.scope === 'all';
}

/** `documents` trigger rows: the row and every present image must resolve and name a visible owner. */
function documentsEventVisible(event: AuditEventDto, context: VisibilityContext): boolean {
  if (!documentVisible(event.entityId, context)) return false;
  const sides = presentSides(event);
  if (sides.length === 0) return false;
  for (const side of sides) {
    if (!isObject(side)) return false;
    if (
      side['tenant_id'] !== context.scope.tenantId ||
      side['organization_id'] !== context.scope.organizationId ||
      side['id'] !== event.entityId
    ) {
      return false;
    }
    const owner = imageOwner(side);
    if (owner === undefined || owner === null) return false;
    if (!ownerVisible(owner, context, event.entityId)) return false;
  }
  return true;
}

/** `document_versions` trigger rows: the version must resolve to its document, and every image must agree. */
function documentVersionsEventVisible(event: AuditEventDto, context: VisibilityContext): boolean {
  const version = context.versions.get(event.entityId);
  if (version === undefined) return false;
  const sides = presentSides(event);
  if (sides.length === 0) return false;
  for (const side of sides) {
    if (!isObject(side)) return false;
    const documentId = side['document_id'];
    if (
      side['tenant_id'] !== context.scope.tenantId ||
      side['organization_id'] !== context.scope.organizationId ||
      side['id'] !== event.entityId ||
      typeof documentId !== 'string' ||
      !UUID.test(documentId) ||
      documentId !== version.documentId
    ) {
      return false;
    }
  }
  return documentVisible(version.documentId, context);
}

/** `document` service events: the entity id resolves to the row, and any meta image must name that same owner. */
function serviceDocumentVisible(event: AuditEventDto, context: VisibilityContext): boolean {
  const document = context.documents.get(event.entityId);
  if (document === undefined) return false;
  const claimed = claimedIdentity(event);
  if (claimed === null) return false;
  if (
    claimed !== undefined &&
    (claimed.ownerType !== document.ownerType || claimed.ownerId !== document.ownerId)
  ) {
    return false;
  }
  return ownerVisible(document, context, document.id);
}

/** `document_version` service events: entity id -> version -> document, with any meta image naming the same owner. */
function serviceDocumentVersionVisible(event: AuditEventDto, context: VisibilityContext): boolean {
  const version = context.versions.get(event.entityId);
  if (version === undefined) return false;
  const document = context.documents.get(version.documentId);
  if (document === undefined) return false;
  const claimed = claimedIdentity(event);
  if (claimed === null) return false;
  if (
    claimed !== undefined &&
    (claimed.ownerType !== document.ownerType || claimed.ownerId !== document.ownerId)
  ) {
    return false;
  }
  return ownerVisible(document, context, document.id);
}

function candidateVisible(event: AuditEventDto, context: VisibilityContext): boolean {
  if (!eventInScope(event, context.scope)) return false;
  switch (event.entityType) {
    case 'documents':
      return documentsEventVisible(event, context);
    case 'document_versions':
      return documentVersionsEventVisible(event, context);
    case 'document':
      return serviceDocumentVisible(event, context);
    case 'document_version':
      return serviceDocumentVersionVisible(event, context);
    default:
      return false;
  }
}

/** The four families whose events this filter classifies. */
export function isDocumentAuditEvent(event: Pick<AuditEventDto, 'entityType'>): boolean {
  return DOCUMENT_AUDIT_ENTITY_TYPES.has(event.entityType);
}

/**
 * Whether an event passes the linked-document filter. A candidate with no computed answer is withheld; any other
 * event is unchanged (true), so this filter narrows only the document families.
 */
export function documentAuditEventVisible(
  event: Pick<AuditEventDto, 'id' | 'entityType'>,
  visibility: DocumentAuditVisibility,
): boolean {
  return !isDocumentAuditEvent(event) || visibility.get(event.id) === true;
}

/**
 * Resolves every candidate event's document/version/owner link in the caller's transaction and returns one entry
 * per candidate id. Queries are bounded to one per linked table using the page's ids, and none when the principal
 * cannot read this scope.
 */
export async function loadDocumentAuditVisibility(
  tx: DbTransaction,
  scope: TxScope,
  principal: Principal | undefined,
  events: readonly AuditEventDto[],
): Promise<DocumentAuditVisibility> {
  const candidates = events.filter(isDocumentAuditEvent);
  if (candidates.length === 0) return NO_DOCUMENT_AUDIT_VISIBILITY;
  if (!staffAt(principal, scope)) {
    return new Map<string, boolean>(candidates.map((event) => [event.id, false]));
  }

  const documentIds = new Set<string>();
  const versionIds = new Set<string>();
  const employeeOwnerIds = new Set<string>();
  const expenseOwnerIds = new Set<string>();
  const travelAdvanceOwnerIds = new Set<string>();
  const attendanceOwnerIds = new Set<string>();
  const leaveRequestOwnerIds = new Set<string>();
  for (const event of candidates) {
    if (!eventInScope(event, scope) || !UUID.test(event.entityId)) continue;
    if (event.entityType === 'documents' || event.entityType === 'document') {
      documentIds.add(event.entityId);
    } else {
      versionIds.add(event.entityId);
    }
    for (const owner of nameableOwners(event)) {
      if (owner.ownerType === EMPLOYEE_DOCUMENT_OWNER_TYPE) employeeOwnerIds.add(owner.ownerId);
      if (owner.ownerType === 'expense_claim') expenseOwnerIds.add(owner.ownerId);
      if (owner.ownerType === 'travel_advance') travelAdvanceOwnerIds.add(owner.ownerId);
      if (owner.ownerType === ATTENDANCE_CHECKIN_OWNER_TYPE) attendanceOwnerIds.add(owner.ownerId);
      if (owner.ownerType === 'leave_request') leaveRequestOwnerIds.add(owner.ownerId);
    }
  }

  const versionRows: VersionRow[] =
    versionIds.size === 0
      ? []
      : await tx
          .select({ id: documentVersions.id, documentId: documentVersions.documentId })
          .from(documentVersions)
          .where(
            scoped(scope).where(documentVersions, inArray(documentVersions.id, [...versionIds])),
          );
  for (const version of versionRows) documentIds.add(version.documentId);

  const documentRows: DocumentRow[] =
    documentIds.size === 0
      ? []
      : await tx
          .select({ id: documents.id, ownerType: documents.ownerType, ownerId: documents.ownerId })
          .from(documents)
          .where(scoped(scope).where(documents, inArray(documents.id, [...documentIds])));
  for (const document of documentRows) {
    if (document.ownerType === EMPLOYEE_DOCUMENT_OWNER_TYPE && UUID.test(document.ownerId)) {
      employeeOwnerIds.add(document.ownerId);
    }
    if (document.ownerType === 'expense_claim' && UUID.test(document.ownerId)) {
      expenseOwnerIds.add(document.ownerId);
    }
    if (document.ownerType === 'travel_advance' && UUID.test(document.ownerId)) {
      travelAdvanceOwnerIds.add(document.ownerId);
    }
    if (document.ownerType === ATTENDANCE_CHECKIN_OWNER_TYPE && UUID.test(document.ownerId)) {
      attendanceOwnerIds.add(document.ownerId);
    }
    if (document.ownerType === 'leave_request' && UUID.test(document.ownerId)) {
      leaveRequestOwnerIds.add(document.ownerId);
    }
  }

  const employeeDocumentRows: EmployeeDocumentRow[] =
    employeeOwnerIds.size === 0
      ? []
      : await tx
          .select({
            id: employeeDocuments.id,
            employeeId: employeeDocuments.employeeId,
            documentId: employeeDocuments.documentId,
          })
          .from(employeeDocuments)
          .where(
            scoped(scope).where(
              employeeDocuments,
              inArray(employeeDocuments.id, [...employeeOwnerIds]),
            ),
          );

  const employeeIds = [...new Set(employeeDocumentRows.map((row) => row.employeeId))];
  const employeeRows: EmployeeRow[] =
    employeeIds.length === 0
      ? []
      : await tx
          .select({
            id: employees.id,
            userId: employees.userId,
            tenantId: employees.tenantId,
            organizationId: employees.organizationId,
          })
          .from(employees)
          .where(scoped(scope).where(employees, inArray(employees.id, employeeIds)));

  const expenseRows: ExpenseClaimRow[] =
    expenseOwnerIds.size === 0
      ? []
      : await tx
          .select({
            id: expenseClaims.id,
            employeeId: expenseClaims.employeeId,
            tenantId: expenseClaims.tenantId,
            organizationId: expenseClaims.organizationId,
            userId: employees.userId,
          })
          .from(expenseClaims)
          .innerJoin(
            employees,
            and(
              eq(employees.tenantId, expenseClaims.tenantId),
              eq(employees.organizationId, expenseClaims.organizationId),
              eq(employees.id, expenseClaims.employeeId),
            ),
          )
          .where(
            scoped(scope).where(expenseClaims, inArray(expenseClaims.id, [...expenseOwnerIds])),
          );

  const travelAdvanceRows: ExpenseClaimRow[] =
    travelAdvanceOwnerIds.size === 0
      ? []
      : await tx
          .select({
            id: travelAdvances.id,
            employeeId: travelAdvances.employeeId,
            tenantId: travelAdvances.tenantId,
            organizationId: travelAdvances.organizationId,
            userId: employees.userId,
          })
          .from(travelAdvances)
          .innerJoin(
            employees,
            and(
              eq(employees.tenantId, travelAdvances.tenantId),
              eq(employees.organizationId, travelAdvances.organizationId),
              eq(employees.id, travelAdvances.employeeId),
            ),
          )
          .where(
            scoped(scope).where(
              travelAdvances,
              inArray(travelAdvances.id, [...travelAdvanceOwnerIds]),
            ),
          );

  const attendanceCheckinRows: AttendanceCheckinRow[] =
    attendanceOwnerIds.size === 0
      ? []
      : await tx
          .select({
            id: attendanceCheckins.id,
            tenantId: attendanceCheckins.tenantId,
            organizationId: attendanceCheckins.organizationId,
            photoDocumentId: attendanceCheckins.photoDocumentId,
          })
          .from(attendanceCheckins)
          .where(
            scoped(scope).where(
              attendanceCheckins,
              inArray(attendanceCheckins.id, [...attendanceOwnerIds]),
            ),
          );

  const leaveRequestRows: LeaveRequestOwnerRow[] =
    leaveRequestOwnerIds.size === 0
      ? []
      : await tx
          .select({
            id: leaveRequests.id,
            tenantId: leaveRequests.tenantId,
            organizationId: leaveRequests.organizationId,
            employeeUserId: employees.userId,
          })
          .from(leaveRequests)
          .innerJoin(
            employees,
            and(
              eq(employees.tenantId, leaveRequests.tenantId),
              eq(employees.organizationId, leaveRequests.organizationId),
              eq(employees.id, leaveRequests.employeeId),
            ),
          )
          .where(
            scoped(scope).where(
              leaveRequests,
              inArray(leaveRequests.id, [...leaveRequestOwnerIds]),
            ),
          );

  const context: VisibilityContext = {
    scope,
    principal,
    documents: new Map<string, DocumentRow>(documentRows.map((row) => [row.id, row])),
    versions: new Map<string, VersionRow>(versionRows.map((row) => [row.id, row])),
    employeeDocuments: new Map<string, EmployeeDocumentRow>(
      employeeDocumentRows.map((row) => [row.id, row]),
    ),
    employees: new Map<string, EmployeeRow>(employeeRows.map((row) => [row.id, row])),
    expenseClaims: new Map<string, ExpenseClaimRow>(expenseRows.map((row) => [row.id, row])),
    travelAdvances: new Map<string, ExpenseClaimRow>(travelAdvanceRows.map((row) => [row.id, row])),
    attendanceCheckins: new Map<string, AttendanceCheckinRow>(
      attendanceCheckinRows.map((row) => [row.id, row]),
    ),
    leaveRequests: new Map<string, LeaveRequestOwnerRow>(
      leaveRequestRows.map((row) => [row.id, row]),
    ),
  };

  return new Map<string, boolean>(
    candidates.map((event) => [event.id, candidateVisible(event, context)]),
  );
}
