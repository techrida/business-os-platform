// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

import { OfflineRetry } from './offline-retry';
import OfflinePage from './page';

describe('offline page', () => {
  it('O1 shows the offline title, the sentence and Retry', async () => {
    const view = await mountForm(<OfflinePage />);
    try {
      expect(view.container.textContent).toContain('You are offline');
      expect(view.container.textContent).toContain(
        'The connection is lost. This page will try again when it is back.',
      );
      const buttons = [...view.container.querySelectorAll('button')];
      expect(buttons.some((button) => button.textContent === 'Retry')).toBe(true);
    } finally {
      await view.unmount();
    }
  });

  it('O2 Retry and coming back online both reload', async () => {
    const reload = vi.fn();
    const view = await mountForm(<OfflineRetry reload={reload} />);
    await click(view.container.querySelector('button'));
    window.dispatchEvent(new Event('online'));
    expect(reload).toHaveBeenCalledTimes(2);
    await view.unmount();
    window.dispatchEvent(new Event('online'));
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('O3 retries after a backoff when mounted online on a real route, and stops after three tries', async () => {
    vi.useFakeTimers();
    const originalOnline = Object.getOwnPropertyDescriptor(window.navigator, 'onLine');
    window.sessionStorage.clear();
    window.history.replaceState(null, '', '/memos');
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
    try {
      const reload = vi.fn();
      for (const delay of [1000, 2000, 4000]) {
        const view = await mountForm(<OfflineRetry reload={reload} />);
        vi.advanceTimersByTime(delay - 1);
        expect(reload).toHaveBeenCalledTimes(0);
        vi.advanceTimersByTime(1);
        expect(reload).toHaveBeenCalledTimes(1);
        reload.mockClear();
        await view.unmount();
      }
      // Fourth mount stops auto-retrying so a down server does not loop forever.
      const fourth = await mountForm(<OfflineRetry reload={reload} />);
      vi.advanceTimersByTime(10_000);
      expect(reload).not.toHaveBeenCalled();
      await fourth.unmount();

      // Direct visits to /offline never auto-reload.
      window.sessionStorage.clear();
      window.history.replaceState(null, '', '/offline');
      const direct = await mountForm(<OfflineRetry reload={reload} />);
      vi.advanceTimersByTime(10_000);
      expect(reload).not.toHaveBeenCalled();
      await direct.unmount();

      // Mounting while offline waits for the online event instead of scheduling a timer.
      window.history.replaceState(null, '', '/memos');
      Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
      const offline = await mountForm(<OfflineRetry reload={reload} />);
      vi.advanceTimersByTime(10_000);
      expect(reload).not.toHaveBeenCalled();
      await offline.unmount();
    } finally {
      window.history.replaceState(null, '', '/');
      window.sessionStorage.clear();
      if (originalOnline) {
        Object.defineProperty(window.navigator, 'onLine', originalOnline);
      }
      vi.useRealTimers();
    }
  });
});
