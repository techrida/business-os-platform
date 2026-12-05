import { describe, expect, it } from 'vitest';

import {
  ALL_INBOX_TYPES,
  ALL_NAV,
  ALL_NAV_TABS,
  ALL_QUICK_ACTIONS,
  ALL_SETTINGS,
  buildNavGroups,
  buildSettingsGroups,
} from './assemble';
import * as commercial from './commercial';
import * as core from './core';
import * as finance from './finance';
import * as people from './people';
import * as platform from './platform';
import * as supply from './supply';
import type { NavEntry, NavTabEntry, SettingsEntry } from './types';

const unique = (list: readonly string[]) => new Set(list).size === list.length;

const NAV_BY_LANE = [
  ['core', core.CORE_NAV, core.CORE_NAV_TABS],
  ['platform', platform.PLATFORM_NAV, platform.PLATFORM_NAV_TABS],
  ['finance', finance.FINANCE_NAV, finance.FINANCE_NAV_TABS],
  ['people', people.PEOPLE_NAV, people.PEOPLE_NAV_TABS],
  ['supply', supply.SUPPLY_NAV, supply.SUPPLY_NAV_TABS],
  ['commercial', commercial.COMMERCIAL_NAV, commercial.COMMERCIAL_NAV_TABS],
] as const;

const LANE_QUICK_ACTIONS = [
  ['platform', platform.PLATFORM_QUICK_ACTIONS],
  ['finance', finance.FINANCE_QUICK_ACTIONS],
  ['people', people.PEOPLE_QUICK_ACTIONS],
  ['supply', supply.SUPPLY_QUICK_ACTIONS],
  ['commercial', commercial.COMMERCIAL_QUICK_ACTIONS],
] as const;

describe('registry rules', () => {
  it('ids and keys are unique across lanes', () => {
    expect(unique(ALL_NAV.map((entry) => entry.id))).toBe(true);
    expect(unique(ALL_NAV_TABS.map((tab) => tab.id))).toBe(true);
    expect(unique(ALL_SETTINGS.map((section) => section.id))).toBe(true);
    expect(unique(ALL_QUICK_ACTIONS.map((tile) => tile.key))).toBe(true);
    expect(unique(ALL_INBOX_TYPES.map((type) => type.documentType))).toBe(true);
    expect(unique([...ALL_NAV.map((entry) => entry.id), ...ALL_NAV_TABS.map((tab) => tab.id)])).toBe(
      true,
    );
  });

  it('every id starts with its lane name and a dot', () => {
    for (const [lane, nav, tabs] of NAV_BY_LANE) {
      for (const { id } of [...nav, ...tabs]) expect(id, lane).toMatch(new RegExp(`^${lane}\\.`));
    }
    for (const [lane, tiles] of LANE_QUICK_ACTIONS) {
      for (const { key } of tiles) expect(key, lane).toMatch(new RegExp(`^${lane}\\.`));
    }
  });

  it('no lane file other than core uses a temporary group id', () => {
    for (const [lane, nav] of NAV_BY_LANE.slice(1)) {
      for (const entry of nav) {
        expect(['sales-management', 'payments', 'payables'], `${lane} ${entry.id}`).not.toContain(
          entry.group,
        );
      }
    }
  });

  it('no two entries share a label in one group, and no two entries or two tabs share an address', () => {
    const groups = new Set(ALL_NAV.map((entry) => entry.group));
    for (const group of groups) {
      const labels = ALL_NAV.filter((entry) => entry.group === group).map((entry) => entry.label);
      expect(unique(labels), group).toBe(true);
    }
    expect(unique(ALL_NAV.flatMap((entry) => (entry.href === undefined ? [] : [entry.href])))).toBe(
      true,
    );
    expect(unique(ALL_NAV_TABS.map((tab) => tab.href))).toBe(true);
  });

  it('every tab belongs to an entry that exists', () => {
    const ids = new Set(ALL_NAV.map((entry) => entry.id));
    for (const tab of ALL_NAV_TABS) expect(ids.has(tab.entry), tab.id).toBe(true);
  });

  it('every address is absolute', () => {
    const hrefs = [
      ...ALL_NAV.flatMap((entry) => (entry.href === undefined ? [] : [entry.href])),
      ...ALL_NAV_TABS.map((tab) => tab.href),
      ...ALL_SETTINGS.map((section) => section.href),
      ...ALL_QUICK_ACTIONS.map((tile) => tile.href),
    ];
    for (const href of hrefs) expect(href).toMatch(/^\//);
  });

  it("the assembled lists hold every lane's rows, core first", () => {
    const sum = (lists: readonly (readonly unknown[])[]) =>
      lists.reduce((total, list) => total + list.length, 0);

    expect(ALL_NAV.slice(0, core.CORE_NAV.length)).toEqual(core.CORE_NAV);
    expect(ALL_NAV).toHaveLength(
      sum([
        core.CORE_NAV,
        platform.PLATFORM_NAV,
        finance.FINANCE_NAV,
        people.PEOPLE_NAV,
        supply.SUPPLY_NAV,
        commercial.COMMERCIAL_NAV,
      ]),
    );
    expect(ALL_SETTINGS.slice(0, core.CORE_SETTINGS.length)).toEqual(core.CORE_SETTINGS);
    expect(ALL_SETTINGS).toHaveLength(
      sum([
        core.CORE_SETTINGS,
        platform.PLATFORM_SETTINGS,
        finance.FINANCE_SETTINGS,
        people.PEOPLE_SETTINGS,
        supply.SUPPLY_SETTINGS,
        commercial.COMMERCIAL_SETTINGS,
      ]),
    );
    expect(ALL_QUICK_ACTIONS.slice(0, core.CORE_QUICK_ACTIONS.length)).toEqual(
      core.CORE_QUICK_ACTIONS,
    );
    expect(ALL_QUICK_ACTIONS).toHaveLength(
      sum([
        core.CORE_QUICK_ACTIONS,
        platform.PLATFORM_QUICK_ACTIONS,
        finance.FINANCE_QUICK_ACTIONS,
        people.PEOPLE_QUICK_ACTIONS,
        supply.SUPPLY_QUICK_ACTIONS,
        commercial.COMMERCIAL_QUICK_ACTIONS,
      ]),
    );
    expect(ALL_INBOX_TYPES.slice(0, core.CORE_INBOX_TYPES.length)).toEqual(core.CORE_INBOX_TYPES);
    expect(ALL_INBOX_TYPES).toHaveLength(
      sum([
        core.CORE_INBOX_TYPES,
        platform.PLATFORM_INBOX_TYPES,
        finance.FINANCE_INBOX_TYPES,
        people.PEOPLE_INBOX_TYPES,
        supply.SUPPLY_INBOX_TYPES,
        commercial.COMMERCIAL_INBOX_TYPES,
      ]),
    );
  });
});

describe('buildNavGroups', () => {
  const entry = (id: string, group: NavEntry['group'], order: number): NavEntry => ({
    id,
    group,
    order,
    label: id,
    href: `/${id}`,
    icon: 'inbox',
    phase: 'P1',
  });
  const tab = (id: string, href: string, order: number, ready: boolean): NavTabEntry => ({
    id,
    entry: 'core.hub',
    label: id,
    href,
    order,
    permission: 'any',
    ready,
  });

  it('returns every group in order and sorts entries by order, then id', () => {
    const groups = buildNavGroups(
      [
        { id: 'work', label: 'Work' },
        { id: 'crm', label: 'CRM' },
      ],
      [entry('core.b', 'work', 20), entry('core.a', 'work', 20), entry('core.c', 'work', 10)],
      [],
    );
    expect(groups).toMatchObject([
      { id: 'work', label: 'Work', items: [{ id: 'core.c' }, { id: 'core.a' }, { id: 'core.b' }] },
      { id: 'crm', label: 'CRM', items: [] },
    ]);
  });

  it('sets owns from the ready tabs only, in tab order', () => {
    const [work] = buildNavGroups(
      [{ id: 'work', label: 'Work' }],
      [{ ...entry('core.hub', 'work', 10), href: '/hub' }, entry('core.plain', 'work', 20)],
      [
        tab('core.hub.x', '/hub/x', 20, true),
        tab('core.hub.y', '/y', 10, true),
        tab('core.hub.z', '/hub/z', 5, false),
      ],
    );
    const hub = work?.items.find((item) => item.label === 'core.hub');
    const plain = work?.items.find((item) => item.label === 'core.plain');
    expect(hub).toMatchObject({ owns: ['/y', '/hub/x'] });
    expect(plain).toBeDefined();
    expect('owns' in (plain ?? {})).toBe(false);
  });
});

describe('buildSettingsGroups', () => {
  const section = (id: string, order: number): SettingsEntry => ({
    id: id as SettingsEntry['id'],
    group: 'company-setup',
    order,
    label: id,
    href: `/settings/${id}`,
    icon: 'building',
    description: `Section ${id}`,
    permission: 'admin.settings.write',
    ready: true,
  });

  it('puts each section in its group, sorted, and keeps empty groups', () => {
    const groups = buildSettingsGroups(
      [
        {
          id: 'company-setup',
          label: 'Company',
          href: '/settings/company-setup',
          icon: 'users',
          description: 'Company things.',
        },
        {
          id: 'people',
          label: 'People',
          href: '/settings/people',
          icon: 'users',
          description: 'People things.',
        },
      ],
      [section('b', 20), section('a', 10)],
    );
    expect(groups).toMatchObject([
      {
        id: 'company-setup',
        href: '/settings/company-setup',
        icon: 'users',
        description: 'Company things.',
        sections: [{ id: 'a' }, { id: 'b' }],
      },
      {
        id: 'people',
        href: '/settings/people',
        icon: 'users',
        description: 'People things.',
        sections: [],
      },
    ]);
  });
});
