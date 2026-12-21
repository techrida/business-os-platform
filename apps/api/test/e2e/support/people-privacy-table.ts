import { PEOPLE_AUDIT_RECORD_TYPES } from '@bos/contracts';

// Supertest exposes route JSON as `any`; row probes inspect the live payloads by field name.
/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access */
import type { PrivacyViewer } from '../../../src/test/people-privacy-matrix';
import type { PeoplePrivacyWorld } from './people-privacy-world';

export type Outcome = 'sees' | 'hidden';

export interface WhoSeesWhatRow {
  /** The row of parts/design-people.md:442-465, word for word. */
  data: string;
  expect: Partial<Record<PrivacyViewer, Outcome>>;
  /** Audit record types (PEOPLE_AUDIT_RECORD_TYPES) that hold this data; used by X2 (b). */
  auditTypes: readonly string[];
  probe(world: PeoplePrivacyWorld, viewer: PrivacyViewer): Promise<Outcome>;
}

function result(status: number, matches: boolean): Outcome {
  if (status !== 200 && status !== 403 && status !== 404) {
    throw new Error(`Unexpected privacy probe HTTP status ${status}`);
  }
  return status === 200 && matches ? 'sees' : 'hidden';
}

function includesPeopleAuditType(types: readonly string[]): readonly string[] {
  const allowed = new Set(PEOPLE_AUDIT_RECORD_TYPES);
  return types.filter((type) => allowed.has(type));
}

export const WHO_SEES_WHAT: readonly WhoSeesWhatRow[] = [
  {
    data: 'Directory line (name, position, department, manager)',
    expect: {
      self: 'sees',
      manager: 'sees',
      hr: 'sees',
      finance: 'sees',
      accountant: 'sees',
      management: 'sees',
      founder: 'sees',
      other_staff: 'sees',
    },
    auditTypes: [],
    async probe(world, viewer) {
      const { status, body } = await world.get(viewer, `/v1/employees/${world.ids.S}`);
      return result(status, typeof body?.displayName === 'string');
    },
  },
  {
    data: 'Employee number, work contact, employment details and history',
    expect: {
      self: 'sees',
      manager: 'sees',
      hr: 'sees',
      finance: 'sees',
      accountant: 'hidden',
      management: 'sees',
      founder: 'sees',
      other_staff: 'hidden',
    },
    auditTypes: includesPeopleAuditType(['employees']),
    async probe(world, viewer) {
      const { status, body } = await world.get(viewer, `/v1/employees/${world.ids.S}`);
      return result(status, 'employeeNo' in (body ?? {}));
    },
  },
  {
    data: 'Personal data',
    expect: {
      self: 'sees',
      manager: 'hidden',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    auditTypes: [],
    async probe(world, viewer) {
      const { status, body } = await world.get(viewer, `/v1/employees/${world.ids.S}`);
      return result(status, 'dateOfBirth' in (body ?? {}));
    },
  },
  {
    data: 'Identifiers (PAN and others)',
    expect: {
      self: 'sees',
      manager: 'hidden',
      hr: 'sees',
      finance: 'sees',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    auditTypes: includesPeopleAuditType(['employee_identifiers']),
    async probe(world, viewer) {
      const { status, body } = await world.get(viewer, `/v1/employees/${world.ids.S}`);
      return result(status, 'identifiers' in (body ?? {}));
    },
  },
  {
    data: 'Bank account',
    expect: {
      self: 'sees',
      manager: 'hidden',
      hr: 'sees',
      finance: 'sees',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    auditTypes: includesPeopleAuditType(['employee_bank_accounts']),
    async probe(world, viewer) {
      const { status, body } = await world.get(
        viewer,
        `/v1/employees/${world.ids.S}/bank-accounts`,
      );
      const account = Array.isArray(body)
        ? body.find((item: { id?: string }) => item.id === world.ids.BANK)
        : undefined;
      return result(status, account?.last4 === '7890' && !('accountNumber' in (account ?? {})));
    },
  },
  {
    data: 'Employee documents, shared_with_employee',
    expect: {
      self: 'sees',
      manager: 'hidden',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    auditTypes: includesPeopleAuditType(['employee_documents']),
    async probe(world, viewer) {
      const { status, body } = await world.get(viewer, `/v1/employees/${world.ids.S}/documents`);
      return result(status, Array.isArray(body) && body.some((item) => item.id === world.ids.D1));
    },
  },
  {
    data: 'Employee documents, hr_only',
    expect: {
      self: 'hidden',
      manager: 'hidden',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    auditTypes: includesPeopleAuditType(['employee_documents']),
    async probe(world, viewer) {
      const { status, body } = await world.get(viewer, `/v1/employees/${world.ids.S}/documents`);
      return result(status, Array.isArray(body) && body.some((item) => item.id === world.ids.D2));
    },
  },
  {
    data: 'Leave dates, days, status, balance',
    expect: {
      self: 'sees',
      manager: 'sees',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    auditTypes: includesPeopleAuditType(['leave_requests']),
    async probe(world, viewer) {
      const { status, body } = await world.get(viewer, `/v1/leave/requests/${world.ids.LR}`);
      return result(status, 'startDate' in (body ?? {}));
    },
  },
  {
    data: 'Leave type (sensitive types), reason, medical evidence',
    expect: {
      self: 'sees',
      manager: 'hidden',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    auditTypes: [],
    async probe(world, viewer) {
      const { status, body } = await world.get(viewer, `/v1/leave/requests/${world.ids.LR}`);
      const response = body ?? {};
      const sensitiveFields = ['leaveTypeId', 'leaveTypeName', 'reason', 'evidenceDocumentIds'];
      const shouldSeeSensitiveFields = viewer === 'self' || viewer === 'hr' || viewer === 'founder';
      const matches = shouldSeeSensitiveFields
        ? response.leaveTypeId === world.ids.LEAVE_TYPE &&
          response.leaveTypeName === world.ids.LEAVE_TYPE_NAME &&
          response.reason === 'Seeded private reason'
        : sensitiveFields.some((field) => field in response);
      return result(status, matches);
    },
  },
  {
    data: 'Daily attendance record and corrections',
    expect: {
      self: 'sees',
      manager: 'sees',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    auditTypes: includesPeopleAuditType(['attendance_days', 'attendance_corrections']),
    async probe(world, viewer) {
      const { status, body } = await world.get(
        viewer,
        `/v1/attendance/days/${world.ids.S}?date=${world.ids.DAY}`,
      );
      return result(status, body?.employeeId === world.ids.S && body?.workDate === world.ids.DAY);
    },
  },
  {
    data: 'Check-in coordinates and selfie',
    expect: {
      self: 'sees',
      manager: 'hidden',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    auditTypes: includesPeopleAuditType(['attendance_checkins']),
    async probe(world, viewer) {
      const { status, body } = await world.get(
        viewer,
        `/v1/attendance/days/${world.ids.S}?date=${world.ids.DAY}`,
      );
      return result(status, JSON.stringify(body).includes('"latitude"'));
    },
  },
  {
    data: 'Raw device punches, import batches',
    expect: {
      self: 'hidden',
      manager: 'hidden',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    auditTypes: includesPeopleAuditType(['raw_attendance_logs', 'attendance_import_batches']),
    async probe(world, viewer) {
      const { status, body } = await world.get(viewer, '/v1/attendance/imports');
      const batch = Array.isArray(body)
        ? body.find((item: { id?: string }) => item.id === world.ids.IMPORT)
        : undefined;
      return result(status, batch?.fileName === 'H27 privacy import.csv');
    },
  },
  {
    data: 'Expense claims, advances, receipts',
    expect: {
      self: 'sees',
      manager: 'sees',
      hr: 'hidden',
      finance: 'sees',
      accountant: 'sees',
      management: 'sees',
      founder: 'sees',
      other_staff: 'hidden',
    },
    auditTypes: includesPeopleAuditType(['expense_claims', 'travel_advances']),
    async probe(world, viewer) {
      const { status, body } = await world.get(viewer, `/v1/expenses/claims/${world.ids.EC}`);
      return result(
        status,
        body?.id === world.ids.EC && body?.purpose === 'Privacy matrix expense',
      );
    },
  },
  {
    data: 'Performance: self-review',
    expect: {
      self: 'sees',
      manager: 'sees',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    auditTypes: includesPeopleAuditType(['performance_reviews']),
    async probe(world, viewer) {
      const { status, body } = await world.get(viewer, `/v1/performance/reviews/${world.ids.PR}`);
      const selfPart = body?.parts?.find((part: { partKind?: string }) => part.partKind === 'self');
      return result(status, (JSON.stringify(selfPart) ?? '').includes('Seeded self answer'));
    },
  },
  {
    data: 'Performance: manager evaluation and final rating',
    expect: {
      self: 'hidden',
      manager: 'sees',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    auditTypes: [],
    async probe(world, viewer) {
      const { status, body } = await world.get(viewer, `/v1/performance/reviews/${world.ids.PR}`);
      const managerPart = body?.parts?.find(
        (part: { partKind?: string }) => part.partKind === 'manager',
      );
      return result(status, (JSON.stringify(managerPart) ?? '').includes('Seeded manager answer'));
    },
  },
  {
    data: 'Performance: project-manager feedback',
    expect: {
      self: 'hidden',
      manager: 'sees',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'sees',
    },
    auditTypes: [],
    async probe(world, viewer) {
      const { status, body } = await world.get(viewer, `/v1/performance/reviews/${world.ids.PR}`);
      const projectManagerPart = body?.parts?.find(
        (part: { partKind?: string }) => part.partKind === 'pm_feedback',
      );
      return result(
        status,
        (JSON.stringify(projectManagerPart) ?? '').includes('Seeded pm answer'),
      );
    },
  },
  {
    data: 'Performance: HR moderation note',
    expect: {
      self: 'hidden',
      manager: 'hidden',
      hr: 'sees',
      finance: 'hidden',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    auditTypes: [],
    async probe(world, viewer) {
      const { status, body } = await world.get(viewer, `/v1/performance/reviews/${world.ids.PR}`);
      return result(status, (JSON.stringify(body) ?? '').includes('Seeded moderation note'));
    },
  },
  {
    data: 'Payroll-input register',
    expect: {
      self: 'hidden',
      manager: 'hidden',
      hr: 'sees',
      finance: 'sees',
      accountant: 'hidden',
      management: 'hidden',
      founder: 'sees',
      other_staff: 'hidden',
    },
    auditTypes: includesPeopleAuditType(['payroll_input_registers', 'payroll_input_lines']),
    async probe(world, viewer) {
      const { status, body } = await world.get(viewer, '/v1/payroll-inputs/registers');
      const register = Array.isArray(body)
        ? body.find((item: { id?: string }) => item.id === world.ids.PAYROLL)
        : undefined;
      return result(status, register?.id === world.ids.PAYROLL);
    },
  },
];
