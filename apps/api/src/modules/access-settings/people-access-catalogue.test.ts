// The People part of Settings > Access (P7, H01): the hr role, the seven People permission groups, their labels and
// reach, and the People workflow specs the later units publish. Pure, no database.
// Run with: pnpm --filter @bos/api exec vitest run src/modules/access-settings/people-access-catalogue.test.ts
import { PEOPLE_PERMISSIONS, WorkflowWriteSpecSchema } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  ACCESS_PERMISSION_CATALOGUE,
  ACCESS_PERMISSION_GROUPS,
  ACCESS_ROLE_CATALOGUE,
  P7_PEOPLE_WORKFLOW_SEEDS,
  TIMESHEET_ENTRY_WORKFLOW_SPEC,
  TIMESHEET_ENTRY_WORKFLOW_SPEC_V2,
} from './access-catalogue';

const FORBIDDEN_WORDS = /\b(scopes?|grants?|rbac|seeded|permission key)\b/i;
const PRIVATE_DATA_RISK = 'Reveals private data of other employees.';

const PEOPLE_GROUPS: [key: string, label: string, permissions: string[]][] = [
  [
    'people_employees',
    'Employees',
    [
      'employee.directory.read',
      'employee.read',
      'employee.write',
      'employee.personal.read',
      'employee.personal.write',
      'employee.identifier.read',
      'employee.bank.read',
      'employee.bank.write',
      'employee.document.read',
      'employee.document.restricted.read',
      'employee.document.write',
      'people.structure.manage',
      'people.retention.manage',
    ],
  ],
  ['people_calendar', 'Work calendar', ['calendar.read', 'calendar.manage']],
  [
    'people_leave',
    'Leave',
    [
      'leave.read',
      'leave.sensitive.read',
      'leave.request',
      'leave.balance.adjust',
      'leave.config.manage',
    ],
  ],
  [
    'people_expenses',
    'Expenses',
    ['expense.read', 'expense.claim', 'expense.config.manage', 'expense.advance.recover'],
  ],
  [
    'people_attendance',
    'Attendance',
    [
      'attendance.read',
      'attendance.checkin',
      'attendance.correct',
      'attendance.location.read',
      'attendance.raw.read',
      'attendance.import',
      'attendance.config.manage',
      'attendance.period.lock',
    ],
  ],
  [
    'people_performance',
    'Performance',
    ['performance.read', 'performance.respond', 'performance.manage'],
  ],
  [
    'people_payroll_inputs',
    'Payroll inputs',
    [
      'payroll_input.read',
      'payroll_input.prepare',
      'payroll_input.lock',
      'payroll_input.manual.approve',
    ],
  ],
];

const peopleEntries = () =>
  ACCESS_PERMISSION_CATALOGUE.filter((p) =>
    (PEOPLE_PERMISSIONS as readonly string[]).includes(p.key),
  );

describe('People access catalogue (P7, H01)', () => {
  it('lists hr as an unlocked staff role after operations_officer', () => {
    const keys = ACCESS_ROLE_CATALOGUE.map((r) => r.key);
    expect(keys.indexOf('hr')).toBe(keys.indexOf('operations_officer') + 1);
    expect(ACCESS_ROLE_CATALOGUE.find((r) => r.key === 'hr')).toEqual({
      key: 'hr',
      label: 'HR',
      description: 'Keeps employee records, leave, attendance and reviews.',
      kind: 'staff',
      locked: false,
    });
  });

  it('adds the seven People groups with these keys and labels', () => {
    const people = ACCESS_PERMISSION_GROUPS.filter((g) => g.key.startsWith('people_'));
    expect(people.map((g) => [g.key, g.label, g.permissions])).toEqual(PEOPLE_GROUPS);
  });

  it('labels every People permission and marks the five private-data ones', () => {
    const entries = peopleEntries();
    expect(entries).toHaveLength(39);
    for (const entry of entries) expect(entry.label.length, entry.key).toBeGreaterThan(0);
    expect(
      entries
        .filter((e) => e.risk === PRIVATE_DATA_RISK)
        .map((e) => e.key)
        .sort(),
    ).toEqual(
      [
        'employee.identifier.read',
        'employee.bank.read',
        'employee.document.restricted.read',
        'leave.sensitive.read',
        'attendance.location.read',
      ].sort(),
    );
    expect(entries.filter((e) => e.risk !== undefined && e.risk !== PRIVATE_DATA_RISK)).toEqual([]);
  });

  it('offers own and all on record keys and all on on-off keys, nothing to portal roles', () => {
    for (const entry of peopleEntries()) {
      const expected = entry.kind === 'record' ? ['own', 'all'] : ['all'];
      expect([entry.key, entry.scopesFor.staff]).toEqual([entry.key, expected]);
      expect([entry.key, entry.scopesFor.portal]).toEqual([entry.key, []]);
    }
  });

  it('keeps People labels free of internal vocabulary', () => {
    const texts = [
      ...peopleEntries().flatMap((e) => [e.label, e.risk ?? '']),
      ...ACCESS_PERMISSION_GROUPS.filter((g) => g.key.startsWith('people_')).map((g) => g.label),
      ...ACCESS_ROLE_CATALOGUE.filter((r) => r.key === 'hr').flatMap((r) => [
        r.label,
        r.description,
      ]),
    ];
    for (const text of texts) expect(text).not.toMatch(FORBIDDEN_WORDS);
  });

  it('parses every People seed under the workflow write schema, keyed by its document type', () => {
    expect(P7_PEOPLE_WORKFLOW_SEEDS.map((s) => s.key)).toEqual([
      'leave_request',
      'attendance_correction',
      'expense_claim',
      'travel_advance',
      'payroll_period_reopen',
    ]);
    for (const seed of P7_PEOPLE_WORKFLOW_SEEDS) {
      const parsed = WorkflowWriteSpecSchema.safeParse(seed.spec);
      expect([seed.key, parsed.success, parsed.error?.issues]).toEqual([seed.key, true, undefined]);
      expect(seed.key).toBe(seed.spec.documentType);
    }
    expect(WorkflowWriteSpecSchema.safeParse(TIMESHEET_ENTRY_WORKFLOW_SPEC_V2).success).toBe(true);
  });

  it('starts every People route but the reopening with the line manager', () => {
    for (const seed of P7_PEOPLE_WORKFLOW_SEEDS) {
      const first = seed.spec.steps[0];
      if (seed.key === 'payroll_period_reopen') {
        expect(first?.id).toBe('finance');
      } else {
        expect([seed.key, first]).toEqual([
          seed.key,
          {
            id: 'line_manager',
            kind: 'fact_user',
            fact: 'lineManagerUserId',
            fallbackRoles: ['operations_head', 'management'],
            reason: 'Line manager approval',
          },
        ]);
      }
    }
  });

  it('TIMESHEET_ENTRY_WORKFLOW_SPEC_V2 keeps the project manager step of version 1', () => {
    expect(TIMESHEET_ENTRY_WORKFLOW_SPEC_V2.steps[1]).toEqual(
      TIMESHEET_ENTRY_WORKFLOW_SPEC.steps[1],
    );
    expect(TIMESHEET_ENTRY_WORKFLOW_SPEC_V2.documentType).toBe(
      TIMESHEET_ENTRY_WORKFLOW_SPEC.documentType,
    );
  });
});
