import { describe, expect, it } from 'vitest';

import {
  PEOPLE_INBOX_TYPES,
  PEOPLE_NAV,
  PEOPLE_NAV_TABS,
  PEOPLE_QUICK_ACTIONS,
  PEOPLE_SETTINGS,
} from './people';

describe('People menu registry (P7, H01)', () => {
  it('declares the seven People sidebar entries hidden', () => {
    expect(PEOPLE_NAV.map((e) => [e.id, e.phase])).toEqual([
      ['people.attendance', 'later'],
      ['people.leave', 'later'],
      ['people.expenses', 'later'],
      ['people.my-record', 'later'],
      ['people.employees', 'later'],
      ['people.performance', 'later'],
      ['people.payroll', 'later'],
    ]);
  });

  it('declares the People tabs and settings sections not ready, except the shipped settings (H09, H24)', () => {
    expect(PEOPLE_NAV_TABS).toHaveLength(5);
    expect(PEOPLE_SETTINGS).toHaveLength(9);
    const ready = new Set(['people.calendar', 'people.performance-templates']);
    for (const entry of [...PEOPLE_NAV_TABS, ...PEOPLE_SETTINGS]) {
      expect([entry.id, entry.ready]).toEqual([entry.id, ready.has(entry.id)]);
    }
    expect(PEOPLE_QUICK_ACTIONS).toEqual([]);
    expect(PEOPLE_INBOX_TYPES).toEqual([]);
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
});
