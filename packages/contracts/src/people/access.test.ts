import { describe, expect, it } from 'vitest';

import { DEFAULT_ROLE_PERMISSIONS, PERMISSIONS, type RoleKey } from '../authz.js';
import {
  PEOPLE_AUDIT_RECORD_TYPES,
  PEOPLE_PERMISSIONS,
  PEOPLE_PROPOSED_GRANTS,
  PEOPLE_SENSITIVE_PERMISSIONS,
} from './access.js';

const STAFF_ROLES: readonly RoleKey[] = [
  'management',
  'finance',
  'accountant',
  'sales',
  'marketing',
  'pmo',
  'operations_head',
  'procurement',
  'warehouse',
  'operations_officer',
  'hr',
];
const PORTAL_ROLES: readonly RoleKey[] = ['customer_user', 'vendor_user', 'customer_admin'];

const SELF_SERVICE: readonly (readonly [string, string])[] = [
  ['employee.directory.read', 'all'],
  ['employee.read', 'own'],
  ['employee.personal.read', 'own'],
  ['employee.personal.write', 'own'],
  ['employee.identifier.read', 'own'],
  ['employee.bank.read', 'own'],
  ['employee.document.read', 'own'],
  ['calendar.read', 'all'],
  ['leave.read', 'own'],
  ['leave.sensitive.read', 'own'],
  ['leave.request', 'own'],
  ['expense.read', 'own'],
  ['expense.claim', 'own'],
  ['attendance.read', 'own'],
  ['attendance.checkin', 'own'],
  ['attendance.correct', 'own'],
  ['attendance.location.read', 'own'],
  ['performance.read', 'own'],
  ['performance.respond', 'own'],
];

const SENSITIVE: readonly string[] = [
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
  'leave.read',
  'leave.sensitive.read',
  'leave.request',
  'leave.balance.adjust',
  'expense.read',
  'expense.advance.recover',
  'attendance.read',
  'attendance.correct',
  'attendance.location.read',
  'attendance.raw.read',
  'attendance.import',
  'attendance.period.lock',
  'performance.read',
  'performance.manage',
  'payroll_input.read',
  'payroll_input.prepare',
  'payroll_input.lock',
  'payroll_input.manual.approve',
  'people.retention.manage',
];

// The seven staff-base keys 0355 owns for hr; later lanes add their own hr defaults and test them there.
const HR_STAFF_BASE_KEYS: readonly string[] = [
  'profile.avatar.write',
  'memo.create',
  'memo.update',
  'memo.read',
  'documents.upload',
  'documents.read',
  'approvals.requests.read',
];

const HR_EXPECTED: readonly (readonly [string, string])[] = [
  ...HR_STAFF_BASE_KEYS.map((key) => [key, 'own'] as const),
  ...SELF_SERVICE,
  ['calendar.manage', 'all'],
  ['leave.config.manage', 'all'],
  ['attendance.config.manage', 'all'],
];

function grantsOf(role: RoleKey): Record<string, string | undefined> {
  return DEFAULT_ROLE_PERMISSIONS[role] as Record<string, string | undefined>;
}

const byKey = (a: readonly [string, string], b: readonly [string, string]) =>
  a[0].localeCompare(b[0]);

describe('People access lists', () => {
  it('PEOPLE_PERMISSIONS are 39 distinct keys of PERMISSIONS', () => {
    expect(PEOPLE_PERMISSIONS).toHaveLength(39);
    expect(new Set(PEOPLE_PERMISSIONS).size).toBe(39);
    for (const key of PEOPLE_PERMISSIONS) expect(PERMISSIONS).toContain(key);
  });

  it('PEOPLE_SENSITIVE_PERMISSIONS are the 30 sensitive keys, all People keys', () => {
    expect([...PEOPLE_SENSITIVE_PERMISSIONS].sort()).toEqual([...SENSITIVE].sort());
    for (const key of PEOPLE_SENSITIVE_PERMISSIONS) {
      expect(PEOPLE_PERMISSIONS as readonly string[]).toContain(key);
    }
  });

  it('no role but founder holds a sensitive People key at all', () => {
    for (const [role, grants] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
      if (role === 'founder') continue;
      for (const key of SENSITIVE) {
        expect([role, key, (grants as Record<string, string | undefined>)[key]]).not.toEqual([
          role,
          key,
          'all',
        ]);
      }
    }
  });

  it('every staff role holds the 19 self-service grants', () => {
    for (const role of STAFF_ROLES) {
      const grants = grantsOf(role);
      for (const [key, scope] of SELF_SERVICE) {
        expect([role, key, grants[key]]).toEqual([role, key, scope]);
      }
    }
  });

  it('no portal role holds a People key', () => {
    for (const role of PORTAL_ROLES) {
      const keys = Object.keys(grantsOf(role)).filter((key) =>
        (PEOPLE_PERMISSIONS as readonly string[]).includes(key),
      );
      expect([role, keys]).toEqual([role, []]);
    }
  });

  it('hr holds exactly the staff base, the self-service grants and the three setup grants', () => {
    const held = Object.entries(DEFAULT_ROLE_PERMISSIONS.hr)
      .filter(
        ([key]) =>
          (PEOPLE_PERMISSIONS as readonly string[]).includes(key) ||
          HR_STAFF_BASE_KEYS.includes(key),
      )
      .map(([key, scope]) => [key, scope] as const)
      .sort(byKey);
    expect(HR_EXPECTED).toHaveLength(29);
    expect(held).toEqual([...HR_EXPECTED].sort(byKey));
  });

  it('finance and operations_head may manage the calendar; finance the expense setup', () => {
    expect(grantsOf('finance')['calendar.manage']).toBe('all');
    expect(grantsOf('operations_head')['calendar.manage']).toBe('all');
    expect(grantsOf('finance')['expense.config.manage']).toBe('all');
    expect(grantsOf('operations_head')['expense.config.manage']).toBeUndefined();
    for (const role of STAFF_ROLES.filter(
      (r) => !['finance', 'operations_head', 'hr'].includes(r),
    )) {
      expect([role, grantsOf(role)['calendar.manage']]).toEqual([role, undefined]);
      expect([role, grantsOf(role)['expense.config.manage']]).toEqual([role, undefined]);
    }
  });

  it('PEOPLE_PROPOSED_GRANTS gives only sensitive keys, only at all, only to hr, finance, management and accountant', () => {
    expect(Object.keys(PEOPLE_PROPOSED_GRANTS).sort()).toEqual([
      'accountant',
      'finance',
      'hr',
      'management',
    ]);
    for (const grants of Object.values(PEOPLE_PROPOSED_GRANTS)) {
      for (const [key, scope] of Object.entries(grants ?? {})) {
        expect(SENSITIVE).toContain(key);
        expect(scope).toBe('all');
      }
    }
  });

  it('PEOPLE_AUDIT_RECORD_TYPES has 63 distinct types', () => {
    expect(PEOPLE_AUDIT_RECORD_TYPES).toHaveLength(63);
    expect(new Set(PEOPLE_AUDIT_RECORD_TYPES).size).toBe(63);
  });
});
