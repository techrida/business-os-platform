import { describe, expect, it, vi } from 'vitest';

import { quickActions } from './overview-format';

vi.mock('@/lib/registry/platform', () => {
  const tile = (key: string, order: number) => ({
    key,
    label: key,
    href: `/x/${key}`,
    icon: 'inbox',
    permission: `p.${key}`,
    order,
  });
  return {
    PLATFORM_NAV: [],
    PLATFORM_NAV_TABS: [],
    PLATFORM_SETTINGS: [],
    PLATFORM_QUICK_ACTIONS: [
      tile('platform.first', 5),
      tile('platform.late', 60),
      tile('platform.last', 70),
    ],
    PLATFORM_INBOX_TYPES: [],
  };
});

describe('quickActions', () => {
  it('quick actions come from the registry, sorted, at most six', () => {
    const all = quickActions(() => true);
    expect(all.map((t) => t.key)).toEqual([
      'platform.first',
      'finance.record-payment',
      'lead',
      'customer',
      'finance.new-manual-journal',
      'quotation',
    ]);
    expect(quickActions((p) => p === 'p.platform.late').map((t) => t.key)).toEqual([
      'platform.late',
    ]);
    for (const tile of all)
      expect(Object.keys(tile).sort()).toEqual(['href', 'icon', 'key', 'label']);
  });
});
