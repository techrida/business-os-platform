// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { mountForm } from '@/test/form-interactions';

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
});
