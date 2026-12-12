// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mountForm } from '@/test/form-interactions';
import { FloatingActionBar } from './floating-action-bar';

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

describe('FloatingActionBar', () => {
  it('holds the same form button in place below primary tabs while floating and restores its inline position', async () => {
    const mounted = await mountForm(
      <>
        <header data-shell-header />
        <main>
          <nav data-sticky-tab />
          <form id="edit">
            <FloatingActionBar>
              <button type="submit">Save</button>
            </FloatingActionBar>
          </form>
        </main>
      </>,
    );
    try {
      const { container } = mounted;
      const button = container.querySelector('button')!;
      const bar = button.parentElement!.parentElement!;
      const slot = bar.parentElement!;
      const rect = (top: number, bottom: number, width = 120) =>
        ({ top, bottom, height: bottom - top, left: 200, width }) as DOMRect;
      vi.spyOn(container.querySelector('header')!, 'getBoundingClientRect').mockReturnValue(
        rect(0, 65),
      );
      vi.spyOn(container.querySelector('nav')!, 'getBoundingClientRect').mockReturnValue(
        rect(65, 109),
      );
      vi.spyOn(container.querySelector('main')!, 'getBoundingClientRect').mockReturnValue(
        rect(0, 600),
      );
      const anchor = vi.spyOn(slot, 'getBoundingClientRect').mockReturnValue(rect(200, 240));
      Object.defineProperty(bar, 'offsetHeight', { value: 40 });
      window.dispatchEvent(new Event('scroll'));
      expect(bar.hasAttribute('data-floating')).toBe(false);

      anchor.mockReturnValue(rect(80, 120));
      window.dispatchEvent(new Event('scroll'));
      expect(bar.hasAttribute('data-floating')).toBe(true);
      expect(bar.style.getPropertyValue('--action-top')).toBe('117px');
      expect(slot.style.minHeight).toBe('40px');
      expect(button.form?.id).toBe('edit');
      const controls = button.parentElement!;
      Object.defineProperties(controls, {
        scrollWidth: { value: 250 },
        clientWidth: { value: 120 },
      });
      window.dispatchEvent(new Event('resize'));
      expect(controls.hasAttribute('data-overflow-end')).toBe(true);
      controls.scrollLeft = 130;
      controls.dispatchEvent(new Event('scroll'));
      expect(controls.hasAttribute('data-overflow-end')).toBe(false);

      anchor.mockReturnValue(rect(200, 240));
      window.dispatchEvent(new Event('scroll'));
      expect(bar.hasAttribute('data-floating')).toBe(false);
      expect(slot.style.minHeight).toBe('');
      expect(container.querySelector('button')).toBe(button);
    } finally {
      await mounted.unmount();
    }
  });
});
