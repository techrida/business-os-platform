import { describe, expect, it } from 'vitest';

import { visibleGroups } from '../nav';
import { visibleTabs } from './assemble';
import {
  PEOPLE_INBOX_TYPES,
  PEOPLE_NAV,
  PEOPLE_NAV_TABS,
  PEOPLE_QUICK_ACTIONS,
  PEOPLE_SETTINGS,
} from './people';

// Ids later People units have turned on; each unit appends its own (H10 hand-off).
const P7_NAV = [
  'people.attendance',
  'people.my-record',
  'people.expenses',
  'people.employees',
  'people.performance',
  'people.payroll',
];
const READY_TABS = [
  'people.my-record.work',
  'people.my-record.details',
  'people.my-record.documents',
  'people.my-record.reviews',
  'people.payroll.inputs',
];
// People settings sections their unit has turned on; each later unit appends its id.
const READY_SETTINGS = [
  'people.retention',
  'people.leave-types',
  'people.expense-setup',
  'people.attendance-setup',
  'people.positions',
  'people.go-live',
];

describe('People menu registry (P7, H01)', () => {
  it('declares the seven People sidebar entries, hidden until their unit turns them on', () => {
    expect(PEOPLE_NAV.map((e) => e.id)).toEqual([
      'people.attendance',
      'people.leave',
      'people.expenses',
      'people.my-record',
      'people.employees',
      'people.performance',
      'people.payroll',
    ]);
    for (const entry of PEOPLE_NAV) {
      const phase = P7_NAV.includes(entry.id) ? 'P7' : 'later';
      expect([entry.id, entry.phase]).toEqual([entry.id, phase]);
    }
  });

  it('declares the People tabs and settings sections not ready, except the shipped settings (H09, H19, H24), READY_TABS and READY_SETTINGS', () => {
    expect(PEOPLE_NAV_TABS).toHaveLength(5);
    expect(PEOPLE_SETTINGS).toHaveLength(9);
    const ready = new Set([
      'people.calendar',
      'people.shifts',
      'people.performance-templates',
      ...READY_TABS,
      ...READY_SETTINGS,
    ]);
    for (const entry of [...PEOPLE_NAV_TABS, ...PEOPLE_SETTINGS]) {
      expect([entry.id, entry.ready]).toEqual([entry.id, ready.has(entry.id)]);
    }
    for (const id of READY_SETTINGS) {
      expect([id, PEOPLE_SETTINGS.find((s) => s.id === id)?.ready]).toEqual([id, true]);
    }
    expect(PEOPLE_QUICK_ACTIONS.map((a) => a.key)).toEqual(['people.new-expense']);
    expect(PEOPLE_INBOX_TYPES).toEqual([
      { documentType: 'expense_claim', label: 'Expense claim', chip: 'Expenses' },
      { documentType: 'travel_advance', label: 'Travel advance', chip: 'Expenses' },
      {
        documentType: 'attendance_correction',
        label: 'Attendance correction',
        chip: 'Corrections',
      },
      {
        documentType: 'payroll_period_reopen',
        label: 'Payroll period reopening',
        chip: 'Payroll',
      },
    ]);
  });

  it('uses only the work and people groups and the people settings group', () => {
    expect(new Set(PEOPLE_NAV.map((e) => e.group))).toEqual(new Set(['work', 'people']));
    expect(new Set(PEOPLE_SETTINGS.map((e) => e.group))).toEqual(new Set(['people']));
    const navIds = new Set(PEOPLE_NAV.map((e) => e.id));
    for (const t of PEOPLE_NAV_TABS) expect(navIds.has(t.entry), t.id).toBe(true);
  });

  it('gives no settings section the id of a sidebar entry', () => {
    const navIds = new Set(PEOPLE_NAV.map((e) => e.id));
    expect(PEOPLE_SETTINGS.filter((s) => navIds.has(s.id)).map((s) => s.id)).toEqual([]);
  });

  it('exposes My record > Documents only when employee.document.read is granted', () => {
    expect(visibleTabs('people.my-record', () => false)).toEqual([]);
    const tabs = visibleTabs('people.my-record', (p) => p === 'employee.document.read');
    expect(tabs.map((t) => [t.id, t.href])).toEqual([
      ['people.my-record.documents', '/me/documents'],
    ]);
    const myRecord = visibleGroups(false, (p) => p === 'employee.document.read')
      .flatMap((g) => g.items)
      .find((item) => item.id === 'people.my-record');
    expect(myRecord).toMatchObject({ href: '/me/documents', owns: ['/me/documents'] });
  });
});
