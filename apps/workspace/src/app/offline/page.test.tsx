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
});
