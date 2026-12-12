// Unit tests of the own and team reach of the People audit filter (P7, H04; ruling 2 of 2026-12-12). Every present
// image of an audited row is authorized on its own, so a row that names an allowed employee on one side and an
// outsider on the other is withheld whole, canonical text included. Fakes, no database.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/audit/people-redaction.reach.test.ts
import {
  type AuditEventDto,
  AuditEventDtoSchema,
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSIONS,
  type Permission,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../authz/principal';
import { visibleAuditEvents } from './audit-visibility';
import {
  eventsVisibleUnder,
  needsPeopleAuditReach,
  NO_APPROVAL_DOCUMENT_TYPES,
  NO_PEOPLE_AUDIT_REACH,
  PEOPLE_AUDIT_RULES,
  PEOPLE_AUDIT_TEAM_EXCLUDED_TYPES,
  type PeopleAuditReach,
  type PeopleAuditRule,
  peopleEventsVisibleTo,
} from './people-redaction';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const caller = { tenantId: id(1), organizationId: id(2) };

function staff(
  granted: readonly Permission[],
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

/** A principal on a role's real production grants (packages/contracts/src/authz.ts). */
function productionPrincipal(role: RoleKey): Principal {
  return staff([], 'all', {
    roles: [role],
    grants: new Map<Permission, Scope>(
      Object.entries(DEFAULT_ROLE_PERMISSIONS[role]) as [Permission, Scope][],
    ),
  });
}

function reach(own: readonly string[] = [], team: readonly string[] = []): PeopleAuditReach {
  return { ownEmployeeIds: new Set(own), teamEmployeeIds: new Set(team) };
}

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

const OWN = id(60);
const STRANGER = id(61);
const REPORT = id(62);
const OTHER = id(63);

describe('own and team reach of the People audit filter (P7, H04)', () => {
  it("A1 own shows the caller's own employee rows", () => {
    const p = staff(['employee.read'], 'own');
    const mine = event('employees', null, { id: OWN, legal_name: 'Own Person' });
    const stranger = event('employees', null, { id: STRANGER, legal_name: 'Stranger Person' });
    const removed = event('employees', null, null, { entityId: OWN });

    expect(
      peopleEventsVisibleTo(p, [mine, stranger, removed], NO_APPROVAL_DOCUMENT_TYPES, reach([OWN])),
    ).toEqual([mine, removed]);
  });

  it("A2 team shows a direct report's manager-assignment row", () => {
    const p = staff(['employee.read'], 'own');
    const reportRow = event('employee_manager_assignments', null, {
      employee_id: REPORT,
      kind: 'functional',
    });
    const strangerRow = event('employee_manager_assignments', null, {
      employee_id: OTHER,
      kind: 'functional',
    });

    expect(
      peopleEventsVisibleTo(
        p,
        [reportRow, strangerRow],
        NO_APPROVAL_DOCUMENT_TYPES,
        reach([], [REPORT]),
      ),
    ).toEqual([reportRow]);
  });

  it("A3 team never shows a direct report's employees row", () => {
    const p = staff(['employee.read'], 'own');
    const report = event('employees', null, { id: REPORT, legal_name: 'Report Person' });

    expect(
      peopleEventsVisibleTo(p, [report], NO_APPROVAL_DOCUMENT_TYPES, reach([], [REPORT])),
    ).toEqual([]);
    expect(PEOPLE_AUDIT_TEAM_EXCLUDED_TYPES.has('employees')).toBe(true);
  });

  it('A4 team never opens a permission outside the team list', () => {
    const p = staff(['employee.identifier.read', 'leave.sensitive.read'], 'own');
    const identifier = event('employee_identifiers', null, {
      employee_id: REPORT,
      value: 'PAN-REPORT',
    });
    const leave = event('leave_requests', null, { employee_id: REPORT, reason: 'medical' });

    expect(
      peopleEventsVisibleTo(
        p,
        [identifier, leave],
        NO_APPROVAL_DOCUMENT_TYPES,
        reach([], [REPORT]),
      ),
    ).toEqual([]);
  });

  it('A5 a rule without an employee column never opens by own', () => {
    const p = staff(['employee.document.read'], 'own');
    const documentType = event('employee_document_types', null, { code: 'contract' });

    expect(
      peopleEventsVisibleTo(p, [documentType], NO_APPROVAL_DOCUMENT_TYPES, reach([OWN])),
    ).toEqual([]);
    expect(PEOPLE_AUDIT_RULES.get('employee_document_types')?.employeeColumn).toBeUndefined();
  });

  it("A6 without a reach argument the filter is H01's", () => {
    const p = staff(['employee.read'], 'own');
    const mine = event('employees', null, { id: OWN, legal_name: 'Own Person' });

    expect(peopleEventsVisibleTo(p, [mine])).toEqual([]);
    expect(peopleEventsVisibleTo(p, [mine], NO_APPROVAL_DOCUMENT_TYPES)).toEqual([]);
    expect(
      peopleEventsVisibleTo(p, [mine], NO_APPROVAL_DOCUMENT_TYPES, NO_PEOPLE_AUDIT_REACH),
    ).toEqual([]);
  });

  it('A7 visibleAuditEvents passes the reach through', () => {
    const p = staff(['employee.read'], 'own');
    const reportRow = event('employee_manager_assignments', null, { employee_id: REPORT });
    const strangerRow = event('employee_manager_assignments', null, { employee_id: OTHER });

    expect(
      visibleAuditEvents(
        p,
        [reportRow, strangerRow],
        NO_APPROVAL_DOCUMENT_TYPES,
        reach([], [REPORT]),
      ),
    ).toEqual([reportRow]);
  });

  it('A8 Finance on production grants sees no unrelated People value', () => {
    const finance = productionPrincipal('finance');
    expect(finance.grants.get('employee.read')).toBe('own');
    const events = [
      event('employees', null, { id: STRANGER, legal_name: 'Stranger Person' }),
      event('employee_identifiers', null, { employee_id: STRANGER, value: 'PAN-STRANGER' }),
      event('employee_bank_accounts', null, {
        employee_id: STRANGER,
        account_number: 'ACC-STRANGER',
      }),
      event('employee_manager_assignments', null, { employee_id: STRANGER, kind: 'functional' }),
      event('quotation_lines', null, { unit_cost: '10' }),
    ];
    // The production default loads no reach: an own grant shows the caller's own rows only, a team grant a direct
    // report's, so with neither loaded every People row of another person is withheld whole.
    const shown = peopleEventsVisibleTo(
      finance,
      events,
      NO_APPROVAL_DOCUMENT_TYPES,
      NO_PEOPLE_AUDIT_REACH,
    );

    expect(shown.map((e) => e.entityType)).toEqual(['quotation_lines']);
    const text = JSON.stringify(shown);
    expect(text).not.toContain('Stranger Person');
    expect(text).not.toContain('PAN-STRANGER');
    expect(text).not.toContain('ACC-STRANGER');

    // The same production grants with the caller's own and team reach loaded: own shows the caller's employee row,
    // team (employee.read) shows a direct report's assignment row, and neither opens an identifier or bank account of
    // that report (their permissions are outside the team list) or the report's own employees row (excluded type).
    const ownRow = event('employees', null, { id: OWN, legal_name: 'Own Person' });
    const reportRow = event('employee_manager_assignments', null, {
      employee_id: REPORT,
      kind: 'functional',
    });
    const reportEmployeeRow = event('employees', null, { id: REPORT, legal_name: 'Report Person' });
    const identifierRow = event('employee_identifiers', null, {
      employee_id: REPORT,
      value: 'PAN-REPORT',
    });
    const bankRow = event('employee_bank_accounts', null, {
      employee_id: REPORT,
      account_number: 'ACC-REPORT',
    });
    expect(
      peopleEventsVisibleTo(
        finance,
        [ownRow, reportRow, reportEmployeeRow, identifierRow, bankRow],
        NO_APPROVAL_DOCUMENT_TYPES,
        reach([OWN], [REPORT]),
      ),
    ).toEqual([ownRow, reportRow]);
  });

  it('A9 needsPeopleAuditReach is true only for an own grant on a ruled employee column', () => {
    expect(needsPeopleAuditReach(staff(['employee.read'], 'own'))).toBe(true);
    expect(needsPeopleAuditReach(staff(['employee.read'], 'department'))).toBe(true);
    expect(needsPeopleAuditReach(staff(['employee.read']))).toBe(false);
    expect(needsPeopleAuditReach(staff([...PERMISSIONS]))).toBe(false);
    expect(needsPeopleAuditReach(staff(['employee.document.read'], 'own'))).toBe(false);
    expect(needsPeopleAuditReach(staff(['employee.read'], 'own', { status: 'inactive' }))).toBe(
      false,
    );
    const portal = staff(['employee.read'], 'own', {
      orgKind: 'customer',
      roles: ['customer_admin'],
    });
    expect(needsPeopleAuditReach(portal)).toBe(false);
    expect(needsPeopleAuditReach(undefined)).toBe(false);
  });
});

describe('both images of an audited row are authorized on their own (ruling 2)', () => {
  it('withholds an identifier update when either side is a stranger', () => {
    const p = staff(['employee.identifier.read'], 'own');
    const strangerToOwn = event(
      'employee_identifiers',
      { employee_id: STRANGER, value: 'PAN-STRANGER' },
      { employee_id: OWN, value: 'PAN-OWN' },
    );
    const ownToStranger = event(
      'employee_identifiers',
      { employee_id: OWN, value: 'PAN-OWN' },
      { employee_id: STRANGER, value: 'PAN-STRANGER' },
    );
    const shown = peopleEventsVisibleTo(
      p,
      [strangerToOwn, ownToStranger],
      NO_APPROVAL_DOCUMENT_TYPES,
      reach([OWN]),
    );

    expect(shown).toEqual([]);
    expect(JSON.stringify(shown)).not.toContain('PAN-STRANGER');
  });

  it('withholds a bank-account update when either side is a stranger', () => {
    const p = staff(['employee.bank.read'], 'own');
    const strangerToOwn = event(
      'employee_bank_accounts',
      { employee_id: STRANGER, account_number: 'ACC-STRANGER' },
      { employee_id: OWN, account_number: 'ACC-OWN' },
    );
    const ownToStranger = event(
      'employee_bank_accounts',
      { employee_id: OWN, account_number: 'ACC-OWN' },
      { employee_id: STRANGER, account_number: 'ACC-STRANGER' },
    );
    const shown = peopleEventsVisibleTo(
      p,
      [strangerToOwn, ownToStranger],
      NO_APPROVAL_DOCUMENT_TYPES,
      reach([OWN]),
    );

    expect(shown).toEqual([]);
    expect(JSON.stringify(shown)).not.toContain('ACC-STRANGER');
  });

  it('withholds a manager assignment when either side is outside the team', () => {
    const p = staff(['employee.read'], 'own');
    const strangerToTeam = event(
      'employee_manager_assignments',
      { employee_id: OTHER, kind: 'functional' },
      { employee_id: REPORT, kind: 'functional' },
    );
    const teamToStranger = event(
      'employee_manager_assignments',
      { employee_id: REPORT, kind: 'functional' },
      { employee_id: OTHER, kind: 'functional' },
    );
    const shown = peopleEventsVisibleTo(
      p,
      [strangerToTeam, teamToStranger],
      NO_APPROVAL_DOCUMENT_TYPES,
      reach([], [REPORT]),
    );

    expect(shown).toEqual([]);
  });

  it('shows valid own and team inserts and deletes', () => {
    const p = staff(['employee.read', 'employee.identifier.read'], 'own');
    const ownInsert = event('employee_identifiers', null, { employee_id: OWN, value: 'PAN-OWN' });
    const ownDelete = event('employee_identifiers', { employee_id: OWN, value: 'PAN-OWN' }, null);
    const teamInsert = event('employee_manager_assignments', null, {
      employee_id: REPORT,
      kind: 'functional',
    });
    const teamDelete = event(
      'employee_manager_assignments',
      { employee_id: REPORT, kind: 'functional' },
      null,
    );
    const ownEmployee = event('employees', null, { id: OWN, legal_name: 'Own Person' });
    const items = [ownInsert, ownDelete, teamInsert, teamDelete, ownEmployee];

    expect(
      peopleEventsVisibleTo(p, items, NO_APPROVAL_DOCUMENT_TYPES, reach([OWN], [REPORT])),
    ).toEqual(items);
  });

  it('withholds a malformed side or a side with no ownership', () => {
    const p = staff(['employee.read', 'employee.identifier.read'], 'own');
    const arraySide = event('employee_identifiers', ['employee_id', OWN], { employee_id: OWN });
    const scalarSide = event('employee_identifiers', OWN, { employee_id: OWN });
    const noEmployeeId = event('employee_identifiers', null, { value: 'PAN-NO-OWNER' });
    const renamedWithoutId = event('employees', { id: OWN }, { legal_name: 'Renamed' });
    const shown = peopleEventsVisibleTo(
      p,
      [arraySide, scalarSide, noEmployeeId, renamedWithoutId],
      NO_APPROVAL_DOCUMENT_TYPES,
      reach([OWN], [REPORT]),
    );

    expect(shown).toEqual([]);
  });

  it('falls back to the employee entityId only for a truly image-free employee row', () => {
    const p = staff(['employee.read'], 'own');
    const ownImageless = event('employees', null, null, { entityId: OWN });
    const strangerImageless = event('employees', null, null, { entityId: STRANGER });
    const strangerEmptyImage = event('employees', null, {}, { entityId: STRANGER });
    const reportImageless = event('employees', null, null, { entityId: REPORT });

    expect(
      peopleEventsVisibleTo(p, [ownImageless], NO_APPROVAL_DOCUMENT_TYPES, reach([OWN])),
    ).toEqual([ownImageless]);
    expect(
      peopleEventsVisibleTo(
        p,
        [strangerImageless, strangerEmptyImage],
        NO_APPROVAL_DOCUMENT_TYPES,
        reach([OWN]),
      ),
    ).toEqual([]);
    // The entityId fallback is self-only: it never opens the team side.
    expect(
      peopleEventsVisibleTo(p, [reportImageless], NO_APPROVAL_DOCUMENT_TYPES, reach([], [REPORT])),
    ).toEqual([]);
    // A canonical payload with no parsed image is not genuinely imageless: the entityId must not be trusted for it.
    const hiddenCanonical = event('employees', null, null, {
      entityId: OWN,
      canonical: {
        before: null,
        after: JSON.stringify({ id: STRANGER, legal_name: 'Stranger Person' }),
        meta: null,
      },
    });
    expect(
      peopleEventsVisibleTo(p, [hiddenCanonical], NO_APPROVAL_DOCUMENT_TYPES, reach([OWN])),
    ).toEqual([]);
  });
});

describe('the existing filter behaviour stays', () => {
  it('keeps the all, approval and rowTest behaviour unchanged', () => {
    const founder = staff([...PERMISSIONS]);
    const people = [
      event('employees', null, { id: STRANGER }),
      event('employee_identifiers', null, { employee_id: STRANGER }),
      event('employee_manager_assignments', null, { employee_id: REPORT }),
    ];
    expect(
      peopleEventsVisibleTo(founder, people, NO_APPROVAL_DOCUMENT_TYPES, NO_PEOPLE_AUDIT_REACH),
    ).toEqual(people);

    const leaveRequest = event('approval_requests', null, { document_type: 'leave_request' });
    const auditOnly = staff(['audit.read']);
    expect(
      peopleEventsVisibleTo(
        auditOnly,
        [leaveRequest],
        NO_APPROVAL_DOCUMENT_TYPES,
        reach([OWN], [REPORT]),
      ),
    ).toEqual([]);

    const rules = new Map<string, PeopleAuditRule>([
      [
        'documents',
        {
          readPermission: 'employee.document.restricted.read',
          rowTest: { column: 'owner_type', value: 'employee_document' },
        },
      ],
    ]);
    const quotation = event('documents', null, { owner_type: 'quotation' });
    const documentReader = staff(['employee.document.restricted.read'], 'own');
    expect(
      eventsVisibleUnder(
        rules,
        new Set<string>(),
        documentReader,
        [quotation],
        NO_APPROVAL_DOCUMENT_TYPES,
        reach([OWN]),
      ),
    ).toEqual([quotation]);
  });
});
