import { describe, expect, it, vi } from 'vitest';

import { entryHref, visibleTabs } from './assemble';
import { PLATFORM_NAV } from './platform';

vi.mock('./platform', () => ({
  PLATFORM_NAV: [
    {
      id: 'platform.hub',
      group: 'system',
      order: 10,
      label: 'Hub',
      href: '/platform/hub',
      icon: 'layers',
      phase: 'P7',
    },
  ],
  PLATFORM_NAV_TABS: [
    {
      id: 'platform.hub.a',
      entry: 'platform.hub',
      label: 'A',
      href: '/platform/a',
      order: 20,
      permission: 'a',
      ready: true,
    },
    {
      id: 'platform.hub.b',
      entry: 'platform.hub',
      label: 'B',
      href: '/platform/b',
      order: 10,
      permission: ['b', 'b2'],
      ready: true,
    },
    {
      id: 'platform.hub.c',
      entry: 'platform.hub',
      label: 'C',
      href: '/platform/c',
      order: 5,
      permission: 'a',
      ready: false,
    },
    {
      id: 'platform.other.d',
      entry: 'platform.other',
      label: 'D',
      href: '/platform/d',
      order: 10,
      permission: 'a',
      ready: true,
    },
  ],
  PLATFORM_SETTINGS: [],
  PLATFORM_QUICK_ACTIONS: [],
  PLATFORM_INBOX_TYPES: [],
}));

const ids = (tabs: readonly { id: string }[]) => tabs.map((tab) => tab.id);

describe('visibleTabs', () => {
  it('visibleTabs keeps the ready tabs of one hub that can grants, in order', () => {
    expect(ids(visibleTabs('platform.hub', (p) => p === 'a'))).toEqual(['platform.hub.a']);
    expect(ids(visibleTabs('platform.hub', (p) => p === 'b2'))).toEqual(['platform.hub.b']);
    expect(ids(visibleTabs('platform.hub', () => true))).toEqual([
      'platform.hub.b',
      'platform.hub.a',
    ]);
    expect(visibleTabs('platform.hub', () => false)).toEqual([]);
  });

  it("entryHref is the first visible tab, else the entry's own address", () => {
    const hub = PLATFORM_NAV[0];
    expect(hub).toBeDefined();
    if (hub === undefined) return;
    expect(entryHref(hub, () => true)).toBe('/platform/b');
    expect(entryHref(hub, () => false)).toBe('/platform/hub');
  });
});
