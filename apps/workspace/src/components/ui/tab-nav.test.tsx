// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mountForm } from '@/test/form-interactions';
import { TabNav } from './tab-nav';

const items = [
  { href: '/projects/1', label: 'Overview' },
  { href: '/projects/1/board', label: 'Board' },
];

afterEach(() => vi.restoreAllMocks());

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

describe('page tab navigation', () => {
  it('keeps the current link, morphs at the sticky threshold and fades only while more tabs remain', async () => {
    const mounted = await mountForm(
      <TabNav label="Project" items={items} activeHref={items[1]!.href} />,
    );
    try {
      const nav = mounted.container.querySelector('nav')!;
      expect(nav.hasAttribute('data-sticky-tab')).toBe(true);
      expect(nav.querySelector('[aria-current="page"]')?.textContent).toBe('Board');

      let top = 100;
      vi.spyOn(nav, 'getBoundingClientRect').mockImplementation(() => ({ top }) as DOMRect);
      Object.defineProperties(nav, {
        scrollWidth: { configurable: true, value: 400 },
        clientWidth: { configurable: true, value: 250 },
      });
      window.dispatchEvent(new Event('resize'));
      expect(nav.hasAttribute('data-stuck')).toBe(false);
      expect(nav.hasAttribute('data-overflow-end')).toBe(true);
      top = 0;
      window.dispatchEvent(new Event('scroll'));
      expect(nav.hasAttribute('data-stuck')).toBe(true);
      nav.scrollLeft = 150;
      nav.dispatchEvent(new Event('scroll'));
      expect(nav.hasAttribute('data-overflow-end')).toBe(false);
      top = 100;
      window.dispatchEvent(new Event('scroll'));
      expect(nav.hasAttribute('data-stuck')).toBe(false);
    } finally {
      await mounted.unmount();
    }
  });

  it('does not pin secondary strips', async () => {
    const mounted = await mountForm(
      <TabNav sticky={false} label="Secondary" items={items} activeHref="" />,
    );
    try {
      const nav = mounted.container.querySelector('nav')!;
      expect(nav.hasAttribute('data-sticky-tab')).toBe(false);
      window.dispatchEvent(new Event('scroll'));
      expect(nav.hasAttribute('data-stuck')).toBe(false);
    } finally {
      await mounted.unmount();
    }
  });
});
