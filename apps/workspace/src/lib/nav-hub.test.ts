import { describe, expect, it, vi } from 'vitest';

import { NAV_GROUPS, isBuilt, ownsPath, visibleGroups } from './nav';

vi.mock('@/lib/registry/core', () => ({
  CORE_NAV: [
    {
      id: 'core.hub',
      group: 'work',
      order: 10,
      label: 'Hub',
      href: '/hub',
      icon: 'layers',
      phase: 'P1',
      permission: 'hub.entry',
    },
    {
      id: 'core.plain',
      group: 'work',
      order: 20,
      label: 'Plain',
      href: '/plain',
      icon: 'inbox',
      phase: 'P1',
    },
    {
      id: 'core.deep',
      group: 'work',
      order: 30,
      label: 'Deep',
      href: '/hub/deep',
      icon: 'inbox',
      phase: 'P1',
    },
    {
      id: 'core.later',
      group: 'crm',
      order: 10,
      label: 'Later',
      href: '/later',
      icon: 'inbox',
      phase: 'later',
    },
    {
      id: 'core.p7',
      group: 'crm',
      order: 20,
      label: 'Seven',
      href: '/seven',
      icon: 'inbox',
      phase: 'P7',
    },
  ],
  CORE_NAV_TABS: [
    {
      id: 'core.hub.a',
      entry: 'core.hub',
      label: 'A',
      href: '/hub/a',
      order: 20,
      permission: 'tab.a',
      ready: true,
    },
    {
      id: 'core.hub.b',
      entry: 'core.hub',
      label: 'B',
      href: '/other/b',
      order: 10,
      permission: ['tab.b', 'tab.b2'],
      ready: true,
    },
    {
      id: 'core.hub.c',
      entry: 'core.hub',
      label: 'C',
      href: '/hub/c',
      order: 5,
      permission: 'tab.a',
      ready: false,
    },
    {
      id: 'core.hub.q',
      entry: 'core.hub',
      label: 'Q',
      href: '/hub?view=q',
      order: 30,
      permission: 'tab.q',
      ready: true,
    },
    {
      id: 'core.later.x',
      entry: 'core.later',
      label: 'X',
      href: '/later/x',
      order: 10,
      permission: 'tab.a',
      ready: true,
    },
  ],
  CORE_SETTINGS: [],
  CORE_QUICK_ACTIONS: [],
  CORE_INBOX_TYPES: [],
}));

// Each fixture entry has a unique label, so the tests find items by label.
const hub = NAV_GROUPS.find((g) => g.label === 'Work')?.items.find((i) => i.label === 'Hub');
const shown = (can: (permission: string) => boolean) =>
  visibleGroups(false, can).find((g) => g.label === 'Work')?.items ?? [];
const labelsOf = (items: readonly { label: string }[]) => items.map((item) => item.label);

describe('the hub rule', () => {
  it('a hub owns the addresses of its ready tabs, in tab order', () => {
    expect(hub).toMatchObject({ owns: ['/other/b', '/hub/a', '/hub?view=q'] });
  });

  it('a hub is shown for a visible tab and links to the first one, whatever its own permission', () => {
    expect(shown((p) => p === 'tab.a').find((i) => i.label === 'Hub')?.href).toBe('/hub/a');
    expect(shown((p) => p === 'tab.b2').find((i) => i.label === 'Hub')?.href).toBe('/other/b');
  });

  it('a hub with no visible tab is hidden, even with its own permission', () => {
    expect(labelsOf(shown((p) => p === 'hub.entry'))).not.toContain('Hub');
    expect(labelsOf(shown(() => false))).toEqual(['Plain', 'Deep']);
  });

  it('an entry with phase later stays hidden even with a ready tab', () => {
    const labels = visibleGroups(false, () => true).flatMap((g) => labelsOf(g.items));
    expect(labels).not.toContain('Later');
  });

  it('an entry with phase P7 is built and shown', () => {
    const crm = visibleGroups(false, () => true).find((g) => g.label === 'CRM');
    const seven = crm?.items.find((i) => i.label === 'Seven');
    expect(seven).toBeDefined();
    expect(seven !== undefined && isBuilt(seven)).toBe(true);
  });

  it('the sidebar highlights a hub on every tab address, and a longer address wins', () => {
    expect(ownsPath('/hub/a', '/other/b/123')).toBe(true);
    expect(ownsPath('/hub/a', '/hub')).toBe(true);
    expect(ownsPath('/hub/a', '/hub/a')).toBe(true);
    expect(ownsPath('/hub/a', '/hub/deep/1')).toBe(false);
    expect(ownsPath('/hub/deep', '/hub/deep/1')).toBe(true);
    expect(ownsPath('/plain', '/hub/a')).toBe(false);
    expect(ownsPath('/plain', '/plain-old')).toBe(false);
  });

  it('a tab address with a query string is matched by its path', () => {
    expect(shown((p) => p === 'tab.q').find((i) => i.label === 'Hub')?.href).toBe('/hub?view=q');
    expect(ownsPath('/hub?view=q', '/hub')).toBe(true);
    expect(ownsPath('/hub?view=q', '/hub/a')).toBe(true);
  });
});
