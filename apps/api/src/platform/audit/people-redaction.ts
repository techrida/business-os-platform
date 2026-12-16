// The People and payroll deny filter on the audit trail (P7, H01; P7-PLAN 5e, ruling 19). A row whose record type is
// in PEOPLE_AUDIT_RECORD_TYPES leaves only for a caller its rule allows; a type with no rule leaves for nobody.
// A grant at scope `all` shows a ruled type; from H04 a grant at `own` shows the caller's own rows and, for a team
// permission, a direct report's (PeopleAuditReach). X-S01 calls this on every audit read.
import {
  PEOPLE_AUDIT_RECORD_TYPES as PEOPLE_AUDIT_RECORD_TYPE_LIST,
  PEOPLE_TEAM_READ_PERMISSIONS,
  type AuditEventDto,
  type Permission,
} from '@bos/contracts';

import { can } from '../authz/can';
import type { Principal } from '../authz/principal';
import {
  documentAuditEventVisible,
  type DocumentAuditVisibility,
  NO_DOCUMENT_AUDIT_VISIBILITY,
} from './people-audit-documents';

export interface PeopleAuditRule {
  /** Read permission whose `all` grant shows the event. */
  readPermission: Permission;
  /** Column of the audited row that holds the employee id, used from H04 for the own and team reach. */
  employeeColumn?: string;
  /**
   * When set, the rule covers only rows where a present image of the audited row (`before` or `after`) has `column` equal to `value`;
   * other rows of the type are not People rows and pass unchanged. Used by F16.
   */
  rowTest?: { column: string; value: string };
  /**
   * When set, a row whose audited row (`after`, else `before`) passes `isSalary` is a salary row: only a holder of
   * `readPermission` at `all` sees it, whatever rowTest says. Checked before rowTest. Used by F32.
   */
  salaryTest?: {
    readPermission: Permission;
    isSalary: (row: Readonly<Record<string, unknown>>) => boolean;
  };
}

/** A column-marker test: the row is a salary row when `column` is neither undefined nor null. */
export function hasValue(column: string): (row: Readonly<Record<string, unknown>>) => boolean {
  return (row) => row[column] !== undefined && row[column] !== null;
}

export const SALARY_POSTING_COMPONENT_KEYS: ReadonlySet<string> = new Set(['salary']);
export const SALARY_POSTING_SOURCE_TYPES: ReadonlySet<string> = new Set([
  'salary_payout',
  'payroll_run',
]);
export const SALARY_POSTING_REVERSAL_SOURCE_TYPES: ReadonlySet<string> = new Set([
  'employee_payout',
]);

/** R-14. True when the posting_events image is salary-marked; fails closed for employee payout reversals. */
export function isSalaryPostingEvent(row: Readonly<Record<string, unknown>>): boolean {
  if (
    typeof row['source_type'] === 'string' &&
    SALARY_POSTING_SOURCE_TYPES.has(row['source_type'])
  ) {
    return true;
  }
  const payload = row['payload'];
  if (isObject(payload)) {
    const components = payload['components'];
    if (
      Array.isArray(components) &&
      components.some(
        (component) =>
          isObject(component) &&
          typeof component['key'] === 'string' &&
          SALARY_POSTING_COMPONENT_KEYS.has(component['key']),
      )
    ) {
      return true;
    }
  }
  if (
    row['reverses_event_id'] !== undefined &&
    row['reverses_event_id'] !== null &&
    typeof row['source_type'] === 'string' &&
    SALARY_POSTING_REVERSAL_SOURCE_TYPES.has(row['source_type'])
  ) {
    return true;
  }
  return false;
}

/** Whose People rows a caller may see beyond an `all` grant (P7, H04). Loaded per request by loadPeopleAuditReach. */
export interface PeopleAuditReach {
  /** Employee ids whose `user_id` is the caller. */
  ownEmployeeIds: ReadonlySet<string>;
  /** Employee ids of the caller's direct reports today (as H03's directReportsOf). */
  teamEmployeeIds: ReadonlySet<string>;
}

/** No reach loaded: an `own` or team grant then shows no row (fail closed). */
export const NO_PEOPLE_AUDIT_REACH: PeopleAuditReach = Object.freeze({
  ownEmployeeIds: new Set<string>(),
  teamEmployeeIds: new Set<string>(),
});

/**
 * Types the team reach never opens even when the rule's permission is a team permission. An `employees` audit row is
 * excluded by explicit policy: it is not narrowed to the employment fields a manager may read. The row's owner still
 * sees it through the own reach. (Personal columns such as `gender` are already redacted by migration 0370.)
 */
export const PEOPLE_AUDIT_TEAM_EXCLUDED_TYPES: ReadonlySet<string> = new Set(['employees']);

/** Key: the audit entity type (the bare table name) or an approval document type. */
export const PEOPLE_AUDIT_RULES: ReadonlyMap<string, PeopleAuditRule> = new Map<
  string,
  PeopleAuditRule
>([
  ['employees', { readPermission: 'employee.read', employeeColumn: 'id' }],
  [
    'employee_identifiers',
    { readPermission: 'employee.identifier.read', employeeColumn: 'employee_id' },
  ],
  [
    'employee_bank_accounts',
    { readPermission: 'employee.bank.read', employeeColumn: 'employee_id' },
  ],
  ['positions', { readPermission: 'employee.directory.read' }],
  [
    'employee_position_assignments',
    { readPermission: 'employee.read', employeeColumn: 'employee_id' },
  ],
  [
    'employee_manager_assignments',
    { readPermission: 'employee.read', employeeColumn: 'employee_id' },
  ],
  ['retention_runs', { readPermission: 'people.retention.manage' }],
  ['employee_document_types', { readPermission: 'employee.document.read' }],
  ['employee_documents', { readPermission: 'employee.document.restricted.read' }],
  ['work_calendars', { readPermission: 'calendar.read' }],
  ['work_calendar_weekend_rules', { readPermission: 'calendar.read' }],
  ['holidays', { readPermission: 'calendar.read' }],
  ['holiday_years', { readPermission: 'calendar.read' }],
  ['leave_types', { readPermission: 'leave.read' }],
  ['leave_type_policies', { readPermission: 'leave.read' }],
  ['leave_years', { readPermission: 'leave.read' }],
  ['leave_accrual_runs', { readPermission: 'leave.read' }],
  [
    'leave_balance_entries',
    { readPermission: 'leave.sensitive.read', employeeColumn: 'employee_id' },
  ],
  ['leave_requests', { readPermission: 'leave.sensitive.read', employeeColumn: 'employee_id' }],
  ['expense_categories', { readPermission: 'expense.read' }],
  ['expense_policy_limits', { readPermission: 'expense.read' }],
  ['expense_claims', { readPermission: 'expense.read', employeeColumn: 'employee_id' }],
  ['travel_advances', { readPermission: 'expense.read', employeeColumn: 'employee_id' }],
  ['expense_payment_handoffs', { readPermission: 'expense.read', employeeColumn: 'employee_id' }],
  ['expense_claim_lines', { readPermission: 'expense.read' }],
  ['expense_claim_receipts', { readPermission: 'expense.read' }],
  ['advance_ledger_entries', { readPermission: 'expense.read' }],
  ['attendance_devices', { readPermission: 'attendance.raw.read' }],
  ['attendance_device_users', { readPermission: 'attendance.raw.read' }],
  ['attendance_import_batches', { readPermission: 'attendance.raw.read' }],
  ['attendance_import_errors', { readPermission: 'attendance.raw.read' }],
  [
    'attendance_consents',
    { readPermission: 'attendance.location.read', employeeColumn: 'employee_id' },
  ],
  [
    'attendance_checkins',
    { readPermission: 'attendance.location.read', employeeColumn: 'employee_id' },
  ],
  ['shifts', { readPermission: 'attendance.read' }],
  ['shift_assignments', { readPermission: 'attendance.read' }],
  ['attendance_days', { readPermission: 'attendance.read', employeeColumn: 'employee_id' }],
  ['attendance_corrections', { readPermission: 'attendance.read', employeeColumn: 'employee_id' }],
  ['attendance_periods', { readPermission: 'attendance.read' }],
  ['payroll_manual_inputs', { readPermission: 'payroll_input.read' }],
  ['payroll_input_registers', { readPermission: 'payroll_input.read' }],
  ['payroll_input_lines', { readPermission: 'payroll_input.read' }],
  ['payroll_input_exceptions', { readPermission: 'payroll_input.read' }],
  ['performance_templates', { readPermission: 'performance.manage' }],
  ['performance_template_versions', { readPermission: 'performance.manage' }],
  ['performance_cycles', { readPermission: 'performance.manage' }],
  ['performance_cycle_participants', { readPermission: 'performance.manage' }],
  ['performance_reviews', { readPermission: 'performance.read' }],
  ['performance_review_parts', { readPermission: 'performance.read' }],
  ['performance_goals', { readPermission: 'performance.read' }],
  ['leave_request', { readPermission: 'leave.sensitive.read' }],
  ['attendance_correction', { readPermission: 'attendance.read' }],
  ['expense_claim', { readPermission: 'expense.read' }],
  ['travel_advance', { readPermission: 'expense.read' }],
  ['payroll_period_reopen', { readPermission: 'payroll_input.read' }],
  // Finance's payroll record types (F28): each follows the read permission of its API (names/finance/api.md 4.22). No own reach.
  ['payroll_components', { readPermission: 'payroll.run.read' }],
  ['payroll_component_versions', { readPermission: 'payroll.run.read' }],
  ['payroll_tables', { readPermission: 'payroll.run.read' }],
  ['salary_structures', { readPermission: 'payroll.salary.read' }],
  ['employee_salaries', { readPermission: 'payroll.salary.read' }],
  ['payroll_runs', { readPermission: 'payroll.run.read' }],
  ['payroll_exceptions', { readPermission: 'payroll.run.read' }],
  ['payslips', { readPermission: 'payroll.run.read' }],
  ['payslip_lines', { readPermission: 'payroll.run.read' }],
  [
    'payouts',
    {
      readPermission: 'expense.read',
      rowTest: { column: 'payee_kind', value: 'employee' },
      salaryTest: {
        readPermission: 'payroll.payout.read',
        isSalary: hasValue('payroll_run_id'),
      },
    },
  ],
  [
    'payout_lines',
    {
      readPermission: 'expense.read',
      rowTest: { column: 'source_kind', value: 'people_handoff' },
      salaryTest: { readPermission: 'payroll.payout.read', isSalary: hasValue('payslip_id') },
    },
  ],
  [
    'posting_events',
    {
      readPermission: 'payroll.payout.read',
      salaryTest: {
        readPermission: 'payroll.payout.read',
        isSalary: isSalaryPostingEvent,
      },
    },
  ],
]);

/** Every People and payroll record type (packages/contracts/src/people/access.ts). */
export const PEOPLE_AUDIT_RECORD_TYPES: ReadonlySet<string> = new Set(
  PEOPLE_AUDIT_RECORD_TYPE_LIST,
);

/** True when `principal` holds, at `own` or `department`, the read permission of a rule that names an employee column. */
export function needsPeopleAuditReach(principal: Principal | undefined): boolean {
  if (principal === undefined || principal.orgKind !== 'staff' || principal.status !== 'active') {
    return false;
  }
  for (const rule of PEOPLE_AUDIT_RULES.values()) {
    if (rule.employeeColumn === undefined) continue;
    const scope = principal.grants.get(rule.readPermission);
    if (scope === 'own' || scope === 'department') return true;
  }
  return false;
}

/**
 * Approval request id -> that request's `document_type`, for the approval rows of one page whose own image does not
 * name the document type (RESOLUTIONS-R3 R-13). Loaded by loadApprovalDocumentTypes (people-audit-approvals.ts).
 */
export type ApprovalDocumentTypes = ReadonlyMap<string, string>;

/** No lookup done: every approval row that needs one is withheld (fail closed). */
export const NO_APPROVAL_DOCUMENT_TYPES: ApprovalDocumentTypes = new Map<string, string>();

/**
 * Audit entity types whose row names its approval request but not the document type: the trigger rows of
 * app.approval_steps and app.approval_actions (`request_id` in the image, 0006_approvals.sql:256-258) and the
 * service events of ApprovalsService (`approval_request`, the request id in `entityId`, requests.service.ts:533).
 */
export const APPROVAL_LINKED_ENTITY_TYPES: ReadonlySet<string> = new Set([
  'approval_steps',
  'approval_actions',
  'approval_request',
]);

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The present images of an audited row: `before` then `after`, each only when it is an object. */
function imagesOf(event: Pick<AuditEventDto, 'before' | 'after'>): Record<string, unknown>[] {
  return [event.before, event.after].filter(isObject);
}

/** The present sides of an audited row: `before` then `after`, each when not null, whatever its shape. */
function sidesOf(event: Pick<AuditEventDto, 'before' | 'after'>): unknown[] {
  return [event.before, event.after].filter((v) => v !== null && v !== undefined);
}

/** One entry per side of an approval-linked event that names a request: the request id, or `undefined` when missing. */
function approvalRequestIdsOfEvent(
  event: Pick<AuditEventDto, 'entityType' | 'entityId' | 'before' | 'after'>,
): (string | undefined)[] {
  if (event.entityType === 'approval_request') {
    return [event.entityId !== '' ? event.entityId : undefined];
  }
  if (event.entityType === 'approval_steps' || event.entityType === 'approval_actions') {
    // A side that is not an object names no request: it stays unclassified and the event is withheld.
    const sides = sidesOf(event);
    if (sides.length === 0) return [undefined];
    return sides.map((side) => {
      const v = isObject(side) ? side['request_id'] : undefined;
      return typeof v === 'string' && v !== '' ? v : undefined;
    });
  }
  return [];
}

function mayReadAll(p: Principal | undefined, permission: Permission): boolean {
  if (p === undefined || p.orgKind !== 'staff') return false;
  const decision = can(p, permission);
  return decision.allowed && decision.scope === 'all';
}

/** The employee id one present image names for `column`: its value when a non-empty string, else `undefined`. */
function employeeIdOfImage(image: Record<string, unknown>, column: string): string | undefined {
  const value = image[column];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * Authorization of a row's images for an `own` (or `department`) grant (H04, ruling 2 of 2026-12-12). Every present
 * side must be an object that names the rule's employee column, and each side must be reached on its own. One
 * malformed, missing or unauthorized side withholds the whole event, canonical text included. A genuinely imageless
 * employee row may fall back to its entityId, self only (never the team side), and only when its canonical images are
 * empty too, so no hidden canonical payload passes unknown ownership.
 */
function mayReadOwn(
  p: Principal | undefined,
  rule: PeopleAuditRule,
  type: string,
  event: AuditEventDto,
  reach: PeopleAuditReach,
): boolean {
  if (p === undefined || p.orgKind !== 'staff') return false;
  const column = rule.employeeColumn;
  if (column === undefined) return false;

  const decision = can(p, rule.readPermission);
  if (!decision.allowed || (decision.scope !== 'own' && decision.scope !== 'department')) {
    return false;
  }

  const teamAllowed =
    (PEOPLE_TEAM_READ_PERMISSIONS as readonly string[]).includes(rule.readPermission) &&
    !PEOPLE_AUDIT_TEAM_EXCLUDED_TYPES.has(type);
  const isReached = (employeeId: string): boolean =>
    reach.ownEmployeeIds.has(employeeId) || (teamAllowed && reach.teamEmployeeIds.has(employeeId));

  const sides = sidesOf(event);
  if (sides.length === 0) {
    if (column !== 'id' || event.entityType !== 'employees') return false;
    // A hidden canonical image means the row is not genuinely imageless: never trust the entityId for it.
    if (event.canonical.before !== null || event.canonical.after !== null) return false;
    return event.entityId !== '' && reach.ownEmployeeIds.has(event.entityId);
  }

  return sides.every((side) => {
    if (!isObject(side)) return false;
    const employeeId = employeeIdOfImage(side, column);
    return employeeId !== undefined && isReached(employeeId);
  });
}

/** The distinct approval request ids that the approval-linked events of `items` name in any present image, sorted. */
export function approvalRequestIdsOf(
  items: readonly Pick<AuditEventDto, 'entityType' | 'entityId' | 'before' | 'after'>[],
): string[] {
  const ids = new Set<string>();
  for (const event of items) {
    if (!APPROVAL_LINKED_ENTITY_TYPES.has(event.entityType)) continue;
    for (const requestId of approvalRequestIdsOfEvent(event)) {
      if (requestId !== undefined) ids.add(requestId);
    }
  }
  return [...ids].sort((a, b) => a.localeCompare(b));
}

/**
 * The record types of an event, one per present image (distinct): an approval request's document type (from each of
 * its own images, or for an approval-linked row from `approvalTypes` by each image's request id), else the entity type.
 * `undefined` when a present side cannot be classified: the event is then withheld from everyone (R3B-A06).
 */
export function peopleRecordTypesOf(
  event: Pick<AuditEventDto, 'entityType' | 'entityId' | 'before' | 'after'>,
  approvalTypes: ApprovalDocumentTypes = NO_APPROVAL_DOCUMENT_TYPES,
): readonly string[] | undefined {
  if (event.entityType === 'approval_requests') {
    const sides = sidesOf(event);
    if (sides.length === 0) return undefined;
    const documentTypes = sides.map((side) => (isObject(side) ? side['document_type'] : undefined));
    if (!documentTypes.every((t): t is string => typeof t === 'string' && t !== ''))
      return undefined;
    return [...new Set(documentTypes)];
  }
  if (APPROVAL_LINKED_ENTITY_TYPES.has(event.entityType)) {
    const documentTypes = approvalRequestIdsOfEvent(event).map((requestId) =>
      requestId === undefined ? undefined : approvalTypes.get(requestId),
    );
    if (!documentTypes.every((t): t is string => t !== undefined && t !== '')) return undefined;
    return [...new Set(documentTypes)];
  }
  return [event.entityType];
}

/** The filter with its rules and set passed in, so a test can use its own. */
export function eventsVisibleUnder<E extends AuditEventDto>(
  rules: ReadonlyMap<string, PeopleAuditRule>,
  recordTypes: ReadonlySet<string>,
  principal: Principal | undefined,
  items: readonly E[],
  approvalTypes: ApprovalDocumentTypes = NO_APPROVAL_DOCUMENT_TYPES,
  reach: PeopleAuditReach = NO_PEOPLE_AUDIT_REACH,
): E[] {
  return items.filter((event) => {
    const recordTypesOfEvent = peopleRecordTypesOf(event, approvalTypes);
    if (recordTypesOfEvent === undefined) return false;
    return recordTypesOfEvent.every((type) => {
      const rule = rules.get(type);
      if (rule === undefined) return !recordTypes.has(type);
      const { rowTest, salaryTest } = rule;
      if (salaryTest !== undefined) {
        const row = isObject(event.after)
          ? event.after
          : isObject(event.before)
            ? event.before
            : undefined;
        if (row === undefined && rowTest === undefined) return false;
        if (row !== undefined && salaryTest.isSalary(row)) {
          return mayReadAll(principal, salaryTest.readPermission);
        }
        if (rowTest === undefined) return true;
      }
      if (
        rowTest !== undefined &&
        !imagesOf(event).some((image) => image[rowTest.column] === rowTest.value)
      ) {
        return true;
      }
      // Step 2c: an `all` grant shows the row; otherwise only the caller's own record or an allowed direct report's.
      return (
        mayReadAll(principal, rule.readPermission) ||
        mayReadOwn(principal, rule, type, event, reach)
      );
    });
  });
}

/** A page of events as `principal` may see it. Rows are removed, so a page can be shorter than the limit asked. */
export function peopleEventsVisibleTo<E extends AuditEventDto>(
  principal: Principal | undefined,
  items: readonly E[],
  approvalTypes: ApprovalDocumentTypes = NO_APPROVAL_DOCUMENT_TYPES,
  reach: PeopleAuditReach = NO_PEOPLE_AUDIT_REACH,
  documentVisibility: DocumentAuditVisibility = NO_DOCUMENT_AUDIT_VISIBILITY,
): E[] {
  return eventsVisibleUnder(
    PEOPLE_AUDIT_RULES,
    PEOPLE_AUDIT_RECORD_TYPES,
    principal,
    items,
    approvalTypes,
    reach,
  ).filter((event) => documentAuditEventVisible(event, documentVisibility));
}
