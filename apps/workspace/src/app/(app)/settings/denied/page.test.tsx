// @vitest-environment jsdom
import { act } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../guard', () => ({
  requireSession: vi.fn().mockResolvedValue({
    userId: 'u-1',
    orgKind: 'staff',
    roles: ['sales'],
    accessToken: 'tok',
  }),
}));

import SettingsDeniedPage from './page';

describe('SettingsDeniedPage', () => {
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders valid HTML without nested paragraphs and hydrates without React #418 errors', async () => {
    const element = await SettingsDeniedPage();
    const html = renderToString(element);

    expect(html).toContain('You don&#x27;t have access to Settings');
    expect(html).toContain('Ask the Founder if you need something changed.');
    expect(html).not.toMatch(/<p\b[^>]*>(?:(?!<\/p>).)*<p\b/i);

    const container = document.createElement('div');
    container.innerHTML = html;
    document.body.append(container);

    const recoverableErrors: unknown[] = [];
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const mounted: { root: ReturnType<typeof hydrateRoot> | null } = { root: null };
    try {
      await act(async () => {
        mounted.root = hydrateRoot(container, element, {
          onRecoverableError: (error) => {
            recoverableErrors.push(error);
          },
        });
        await Promise.resolve();
      });

      expect(recoverableErrors).toEqual([]);
      expect(consoleError).not.toHaveBeenCalled();
      expect(container.querySelectorAll('p')).toHaveLength(1);
      expect(container.querySelector('a[href="/"]')?.textContent).toBe('Back to overview');
    } finally {
      if (mounted.root !== null) {
        const current = mounted.root;
        act(() => {
          current.unmount();
        });
      }
      container.remove();
    }
  });
});
