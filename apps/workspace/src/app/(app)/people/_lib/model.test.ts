import type { EmployeeDto, PeopleGapDto, PeopleGapKind } from '@bos/contracts';
import type { Permission } from '@bos/contracts';
import type { Grants } from '@/lib/grants';
import { describe, expect, it } from 'vitest';

import { employeeTabs, GAP_TITLES, gapHref, leavingBadge, statusActions } from './model';

const employee = (overrides: Partial<EmployeeDto> = {}): EmployeeDto => ({
  id: '00000000-0000-4000-8000-000000000001',
  displayName: 'Anita Break',
  legalName: 'Anita Break',
  preferredName: null,
  positionTitle: null,
  departmentId: null,
  departmentName: null,
  manager: null,
  ...overrides,
});

const viewer = (grants: string[] = []) => ({
  grants: new Map(grants.map((grant) => [grant as Permission, 'all' as const])) as Grants,
  employeeId: null,
  directReportCount: 0,
});

describe('People screen model', () => {
  it('draws a tab only when the DTO carries its group', () => {
    const person = employee();
    expect(employeeTabs(person, viewer(), {}).map((tab) => tab.id)).toEqual(['overview']);
    expect(
      employeeTabs(employee({ employeeNo: 'E-1' }), viewer(), {}).map((tab) => tab.id),
    ).toEqual(['overview', 'employment']);
    expect(employeeTabs(employee({ gender: null }), viewer(), {}).map((tab) => tab.id)).toContain(
      'personal',
    );
    expect(
      employeeTabs(employee({ identifiers: [] }), viewer(), {}).map((tab) => tab.id),
    ).toContain('bank-and-ids');
  });

  it('draws a later unit tab only when its panel and grant exist', () => {
    const person = employee();
    expect(
      employeeTabs(person, viewer(['employee.document.read']), {}).map((tab) => tab.id),
    ).not.toContain('documents');
    expect(
      employeeTabs(person, viewer(), { documents: () => null }).map((tab) => tab.id),
    ).not.toContain('documents');
    expect(
      employeeTabs(person, viewer(['employee.document.read']), { documents: () => null }).map(
        (tab) => tab.id,
      ),
    ).toContain('documents');
  });

  it('shows lifecycle actions and departure badges from the record', () => {
    const hr = viewer(['employee.write', 'people.structure.manage']);
    expect(statusActions(employee({ status: 'onboarding' }), hr)).toContain('activate');
    expect(statusActions(employee({ status: 'onboarding' }), hr)).not.toContain('suspend');
    expect(statusActions(employee({ status: 'active' }), hr)).toEqual([
      'edit',
      'assign-position',
      'assign-manager',
      'suspend',
      'record-exit',
      'link-login',
    ]);
    expect(statusActions(employee({ status: 'exited', userId: 'user-1' }), hr)).toEqual([
      'edit',
      'rehire',
      'unlink-login',
    ]);
    expect(statusActions(employee({ status: 'active' }), viewer())).toEqual([]);
    expect(leavingBadge(employee({ status: 'active', exitDate: '2027-01-01' }), '2026-12-14')).toBe(
      'Leaving on 01 Jan 2027',
    );
    expect(leavingBadge(employee({ status: 'exited', exitDate: '2027-01-01' }), '2026-12-14')).toBe(
      null,
    );
  });

  it('titles and links every gap kind', () => {
    expect(Object.keys(GAP_TITLES).sort()).toEqual(
      [
        'no_manager',
        'no_position',
        'incomplete_record',
        'department_mismatch',
        'exited_with_login',
        'login_deactivated',
        'timesheet_route_edited',
      ].sort(),
    );
    const gap = (kind: PeopleGapKind): PeopleGapDto => ({
      kind,
      employee: { id: 'e1', employeeNo: 'E-1', displayName: 'Anita', userId: null },
      detail: '',
    });
    expect(gapHref(gap('department_mismatch'))).toBe('/settings/departments');
    expect(gapHref(gap('timesheet_route_edited'))).toBe('/settings/workflows');
    expect(gapHref(gap('exited_with_login'))).toBe('/settings/users');
    expect(gapHref(gap('no_manager'))).toBe('/people/e1');
  });
});
