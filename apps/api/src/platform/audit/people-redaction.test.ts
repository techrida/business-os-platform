// Unit tests of the People and payroll deny filter on the audit trail (P7, H01; RESOLUTIONS-R3 R-13, R3B-A06), and the
// CI check that every People and payroll record type written by code is in the sensitive set. Fakes, no database.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/audit/people-redaction.test.ts
import { existsSync, readdirSync, readFileSync } from 'node:fs';

import {
  type AuditEventDto,
  AuditEventDtoSchema,
  PERMISSIONS,
  type Permission,
  type Scope,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../authz/principal';
import {
  approvalRequestIdsOf,
  eventsVisibleUnder,
  PEOPLE_AUDIT_RECORD_TYPES,
  PEOPLE_AUDIT_RULES,
  type PeopleAuditRule,
  peopleEventsVisibleTo,
  NO_PEOPLE_AUDIT_REACH,
} from './people-redaction';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const caller = { tenantId: id(1), organizationId: id(2) };

function staff(
  granted: Permission[],
  scope: Scope = 'all',
  over: Partial<Principal> = {},
): Principal {
  return {
    userId: id(3),
    zitadelUserId: 'z-me',
    tenantId: id(1),
    organizationId: id(2),
    orgKind: 'staff',
    partyId: null,
    idpOrgId: id(9),
    roles: ['finance'],
    departmentId: null,
    status: 'active',
    grants: new Map<Permission, Scope>(granted.map((p) => [p, scope])),
    ...over,
  };
}

const founder = staff([...PERMISSIONS]);
const auditOnly = staff(['audit.read']);

let seq = 0;
interface EventOptions {
  entityId?: string;
  canonical?: { before: string | null; after: string | null; meta: string | null };
}
/** An event as AuditService.list returns it, with canonical text the way Postgres prints the jsonb. */
function event(
  entityType: string,
  before: unknown,
  after: unknown,
  options: EventOptions = {},
): AuditEventDto {
  seq += 1;
  const text = (v: unknown) => (v === null ? null : JSON.stringify(v));
  return AuditEventDtoSchema.parse({
    id: String(seq),
    tenantId: caller.tenantId,
    organizationId: caller.organizationId,
    chainMonth: '2026-11-01',
    seq,
    occurredAt: '2026-11-19T10:00:00.000000Z',
    actorKind: 'user',
    actorId: id(3),
    actorDisplayName: 'Asha',
    action: `${entityType}.${before === null ? 'insert' : 'update'}`,
    entityType,
    entityId: options.entityId ?? id(100 + seq),
    before,
    after,
    meta: null,
    canonical: options.canonical ?? { before: text(before), after: text(after), meta: null },
    ip: null,
    userAgent: null,
    correlationId: 'corr-1',
    prevHash: '00'.repeat(32),
    hash: 'ab'.repeat(32),
  });
}

const R1 = '11111111-1111-4111-8111-111111111111';
const R2 = '22222222-2222-4222-8222-222222222222';
const R3 = '33333333-3333-4333-8333-333333333333';
const types = new Map([
  [R1, 'leave_request'],
  [R2, 'quotation'],
]);

describe('people audit filter', () => {
  const employee = event('employees', null, { id: id(60), legal_name: 'Rich Moneyworth' });
  const leave = event('leave_requests', null, { employee_id: id(60), reason: 'medical' });
  const checkin = event('attendance_checkins', null, { employee_id: id(60), latitude: 27.7 });

  it('withholds every People row from a caller without the read grant', () => {
    expect(peopleEventsVisibleTo(auditOnly, [employee, leave, checkin])).toEqual([]);
    expect(peopleEventsVisibleTo(staff(['audit.read', 'leave.read']), [leave])).toEqual([]);
  });

  it('shows a ruled row to a holder of its read permission at all', () => {
    expect(peopleEventsVisibleTo(staff(['employee.read']), [employee, leave])).toEqual([employee]);
    expect(peopleEventsVisibleTo(staff(['leave.sensitive.read']), [employee, leave])).toEqual([
      leave,
    ]);
  });

  it('withholds it from a holder at own', () => {
    expect(peopleEventsVisibleTo(staff(['employee.read'], 'own'), [employee])).toEqual([]);
    expect(peopleEventsVisibleTo(staff(['leave.sensitive.read'], 'own'), [leave])).toEqual([]);
  });

  it('withholds a type with no rule from every caller, the Founder included', () => {
    const payslip = event('payslips', null, { net_pay: '50000' });
    const salary = event('employee_salaries', null, { amount: '90000' });
    expect(peopleEventsVisibleTo(founder, [payslip, salary])).toEqual([]);
    expect(PEOPLE_AUDIT_RULES.has('payslips')).toBe(false);
  });

  it('classifies an approval request by its document type', () => {
    const quotation = event('approval_requests', null, { document_type: 'quotation' });
    const claim = event('approval_requests', null, { document_type: 'expense_claim' });
    expect(peopleEventsVisibleTo(auditOnly, [quotation, claim])).toEqual([quotation]);
    expect(peopleEventsVisibleTo(staff(['expense.read']), [quotation, claim])).toEqual([
      quotation,
      claim,
    ]);
  });

  it('shows a leave_request approval only with leave.sensitive.read at all', () => {
    const request = event('approval_requests', null, { document_type: 'leave_request' });
    expect(peopleEventsVisibleTo(staff(['leave.read']), [request])).toEqual([]);
    expect(peopleEventsVisibleTo(staff(['leave.sensitive.read'], 'own'), [request])).toEqual([]);
    expect(peopleEventsVisibleTo(staff(['leave.sensitive.read']), [request])).toEqual([request]);
  });

  const r1Step = event('approval_steps', null, { request_id: R1 });
  const r1Action = event('approval_actions', null, { request_id: R1, comment: 'medical' });
  const r1Event = event('approval_request', null, { status: 'approved' }, { entityId: R1 });
  const r2Action = event('approval_actions', null, { request_id: R2 });
  const r3Action = event('approval_actions', null, { request_id: R3 });
  const stepWithoutRequest = event('approval_steps', null, {});
  const linked = [r1Step, r1Action, r1Event, r2Action, r3Action, stepWithoutRequest];

  it("classifies an approval step, action and request event by its request's document type", () => {
    expect(peopleEventsVisibleTo(auditOnly, linked, types)).toEqual([r2Action]);
    expect(peopleEventsVisibleTo(staff(['audit.read', 'leave.read']), linked, types)).toEqual([
      r2Action,
    ]);
    expect(
      peopleEventsVisibleTo(staff(['audit.read', 'leave.sensitive.read']), linked, types),
    ).toEqual([r1Step, r1Action, r1Event, r2Action]);
  });

  it('withholds an approval step, action or request event whose request is not found, the Founder included', () => {
    expect(peopleEventsVisibleTo(founder, linked, types)).toEqual([
      r1Step,
      r1Action,
      r1Event,
      r2Action,
    ]);
    expect(peopleEventsVisibleTo(founder, linked)).toEqual([]);
    const unnamed = event('approval_request', null, { status: 'approved' }, { entityId: '' });
    expect(peopleEventsVisibleTo(founder, [unnamed], types)).toEqual([]);
  });

  it('classifies every present image of an approval row and withholds the event when any side is restricted or unclassifiable', () => {
    // (a) restricted to unrestricted: the old side's private text never leaves.
    const moved = event(
      'approval_requests',
      { document_type: 'leave_request', snapshot: { reason: 'S-before' } },
      { document_type: 'quotation' },
      {
        canonical: {
          before: '{"snapshot": {"reason": "S-before"}, "document_type": "leave_request"}',
          after: '{"document_type": "quotation"}',
          meta: null,
        },
      },
    );
    const leaveReader = staff(['audit.read', 'leave.read']);
    const shown = eventsVisibleUnder(PEOPLE_AUDIT_RULES, PEOPLE_AUDIT_RECORD_TYPES, leaveReader, [
      moved,
    ]);
    expect(shown).toEqual([]);
    expect(JSON.stringify(shown)).not.toContain('S-before');
    const sensitiveReader = staff(['audit.read', 'leave.sensitive.read']);
    const kept = eventsVisibleUnder(
      PEOPLE_AUDIT_RULES,
      PEOPLE_AUDIT_RECORD_TYPES,
      sensitiveReader,
      [moved],
    );
    expect(kept).toEqual([moved]);
    expect(kept[0]).toBe(moved);

    // (b) a missing discriminator never falls through to the unruled entity type.
    const noType = event('approval_requests', null, {});
    const typeDropped = event(
      'approval_requests',
      { document_type: 'quotation' },
      { status: 'cancelled' },
    );
    expect(peopleEventsVisibleTo(founder, [noType, typeDropped])).toEqual([]);

    // (c) linked updates: both parents are classified.
    const leaveToQuote = event('approval_actions', { request_id: R1 }, { request_id: R2 });
    expect(peopleEventsVisibleTo(auditOnly, [leaveToQuote], types)).toEqual([]);
    expect(peopleEventsVisibleTo(sensitiveReader, [leaveToQuote], types)).toEqual([leaveToQuote]);
    const unknownToQuote = event('approval_actions', { request_id: R3 }, { request_id: R2 });
    expect(peopleEventsVisibleTo(founder, [unknownToQuote], types)).toEqual([]);
  });

  it('withholds an approval row with a side that is not an object, or an empty document type, the Founder included', () => {
    const arrayBefore = event('approval_requests', ['S-before'], { document_type: 'quotation' });
    const scalarBefore = event('approval_requests', 'S-before', { document_type: 'quotation' });
    const arrayLinked = event('approval_actions', [R1], { request_id: R2 });
    const emptyType = event('approval_actions', null, { request_id: R1 });
    const emptyTypes = new Map([
      [R1, ''],
      [R2, 'quotation'],
    ]);
    for (const p of [auditOnly, founder]) {
      expect(peopleEventsVisibleTo(p, [arrayBefore, scalarBefore], types)).toEqual([]);
      expect(peopleEventsVisibleTo(p, [arrayLinked], types)).toEqual([]);
      expect(peopleEventsVisibleTo(p, [emptyType], emptyTypes)).toEqual([]);
    }
  });

  it('approvalRequestIdsOf lists the distinct request ids of approval-linked rows', () => {
    const memo = event('memo', null, { request_id: R2 });
    expect(approvalRequestIdsOf([...linked, memo])).toEqual([R1, R2, R3].sort());
    // (d) both parent ids of a linked update.
    const update = event('approval_actions', { request_id: R3 }, { request_id: R1 });
    expect(approvalRequestIdsOf([update])).toEqual([R1, R3].sort());
  });

  it('leaves a non-People row alone', () => {
    const line = event('quotation_lines', null, { unit_cost: '10' });
    const shown = peopleEventsVisibleTo(auditOnly, [line]);
    expect(shown).toEqual([line]);
    expect(shown[0]).toBe(line);
  });

  it('a rowTest rule covers only matching rows', () => {
    const rules = new Map<string, PeopleAuditRule>([
      [
        'documents',
        {
          readPermission: 'employee.document.restricted.read',
          rowTest: { column: 'owner_type', value: 'employee_document' },
        },
      ],
    ]);
    const personal = event('documents', null, { owner_type: 'employee_document' });
    const quote = event('documents', null, { owner_type: 'quotation' });
    const reassigned = event(
      'documents',
      { owner_type: 'employee_document' },
      { owner_type: 'quotation' },
    );
    const items = [personal, quote, reassigned];
    expect(eventsVisibleUnder(rules, new Set(), auditOnly, items)).toEqual([quote]);
    const holder = staff(['employee.document.restricted.read']);
    expect(eventsVisibleUnder(rules, new Set(), holder, items)).toEqual(items);
  });

  it('a check-in selfie file event shows only to check-in location readers', () => {
    const selfie = event('documents', null, {
      owner_type: 'attendance_checkin',
      owner_id: id(71),
    });
    const employeeDocument = event('documents', null, {
      owner_type: 'employee_document',
      owner_id: id(72),
    });
    const memo = event('documents', null, { owner_type: 'test_memo', owner_id: id(73) });
    const items = [selfie, employeeDocument, memo];
    const documentVisibility = new Map(items.map((item) => [item.id, true]));
    const visible = (principal: Principal) =>
      peopleEventsVisibleTo(
        principal,
        items,
        undefined,
        NO_PEOPLE_AUDIT_REACH,
        documentVisibility,
      );

    expect(visible(staff(['attendance.location.read']))).toEqual([selfie, memo]);
    expect(visible(staff(['attendance.location.read'], 'own'))).toEqual([memo]);
    expect(visible(staff(['employee.document.restricted.read']))).toEqual([employeeDocument, memo]);
  });

  it('withholds everything from a portal caller', () => {
    const portal = staff([...PERMISSIONS], 'all', {
      orgKind: 'customer',
      roles: ['customer_admin'],
    });
    expect(peopleEventsVisibleTo(portal, [employee, leave, checkin, r1Step], types)).toEqual([]);
    expect(peopleEventsVisibleTo(undefined, [employee, leave, checkin, r1Step], types)).toEqual([]);
  });
});

describe('CI check: every People and payroll record type is in the set', () => {
  const root = new URL('../../../../../', import.meta.url);
  const TABLE = /appSchema\.table\(\s*'([a-z0-9_]+)'/g;
  const ENTITY = /entityType:\s*'([a-z0-9_]+)'/g;
  /** Tables the audit trigger never captures (device punches arrive in bulk and hold no decision). */
  const EXEMPT = new Set(['raw_attendance_logs']);
  const PEOPLE_SCHEMA_FILES = [
    'people',
    'people-structure',
    'people-retention',
    'people-documents',
    'work-calendar',
    'leave',
    'leave-requests',
    'expenses',
    'expenses-handoffs',
    'expenses-advances',
    'attendance',
    'attendance-checkins',
    'attendance-shifts',
    'attendance-days',
    'attendance-periods',
    'payroll-inputs',
    'performance',
    'performance-reviews',
  ];
  const PAYROLL_SCHEMA_FILES = ['payroll', 'payroll-salaries', 'payroll-runs'];
  const MODULE_FOLDERS = [
    'employees',
    'employee-documents',
    'work-calendar',
    'leave',
    'expenses',
    'attendance',
    'performance',
    'payroll-inputs',
    'people-retention',
    'payroll',
  ];

  function matches(text: string, pattern: RegExp): string[] {
    return [...text.matchAll(pattern)].map((m) => m[1] ?? '');
  }

  it('the scanner finds table names and entity types in sample text', () => {
    const sample = [
      "export const leaveRequests = appSchema.table('leave_requests', {",
      "export const x = appSchema.table(\n  'attendance_days',",
      "await this.audit.record(tx, { entityType: 'leave_request', entityId });",
    ].join('\n');
    expect(matches(sample, TABLE)).toEqual(['leave_requests', 'attendance_days']);
    expect(matches(sample, ENTITY)).toEqual(['leave_request']);
  });

  it('every table of a People or payroll schema file is in PEOPLE_AUDIT_RECORD_TYPES', () => {
    const missing: string[] = [];
    for (const name of [...PEOPLE_SCHEMA_FILES, ...PAYROLL_SCHEMA_FILES]) {
      const file = new URL(`packages/db/src/schema/${name}.ts`, root);
      if (!existsSync(file)) continue;
      for (const table of matches(readFileSync(file, 'utf8'), TABLE)) {
        if (!EXEMPT.has(table) && !PEOPLE_AUDIT_RECORD_TYPES.has(table))
          missing.push(`${name}.ts: ${table}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('every entityType literal under a People or payroll module is in PEOPLE_AUDIT_RECORD_TYPES', () => {
    const missing: string[] = [];
    for (const folder of MODULE_FOLDERS) {
      const dir = new URL(`apps/api/src/modules/${folder}/`, root);
      if (!existsSync(dir)) continue;
      for (const entry of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
        if (!entry.endsWith('.ts') || entry.endsWith('.test.ts')) continue;
        for (const type of matches(readFileSync(new URL(entry, dir), 'utf8'), ENTITY)) {
          if (!PEOPLE_AUDIT_RECORD_TYPES.has(type)) missing.push(`${folder}/${entry}: ${type}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('every type with a rule is in the set', () => {
    const missing = [...PEOPLE_AUDIT_RULES.keys()].filter(
      (type) => !PEOPLE_AUDIT_RECORD_TYPES.has(type),
    );
    expect(missing).toEqual([]);
  });
});
