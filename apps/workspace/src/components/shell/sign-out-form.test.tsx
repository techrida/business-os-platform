// @vitest-environment jsdom

import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { localDraftKey, saveDraft } from '@/lib/local-draft';
import { click, mountForm } from '@/test/form-interactions';

import { SignOutForm } from './sign-out-form';

const stopSubmit = (event: Event) => event.preventDefault();

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  window.localStorage.clear();
});

afterEach(() => {
  document.removeEventListener('submit', stopSubmit);
});

describe('sign-out form', () => {
  it('removes kept drafts and leaves other stored values', async () => {
    saveDraft(localDraftKey('lead-note.subject', 'u', 'r'), 'x');
    window.localStorage.setItem('bos.dev-menu', '1');
    document.addEventListener('submit', stopSubmit);

    const mounted = await mountForm(<SignOutForm />);
    try {
      await click(mounted.container.querySelector('button'));
      expect(window.localStorage.getItem('bos.dev-menu')).toBe('1');
      expect(
        Array.from({ length: window.localStorage.length }, (_, index) =>
          window.localStorage.key(index),
        ).filter((key) => key?.startsWith('bos.draft.')),
      ).toEqual([]);
    } finally {
      await mounted.unmount();
    }
  });

  it('posts to the sign-out route as before', () => {
    const html = renderToStaticMarkup(<SignOutForm />);
    expect(html).toContain('method="post"');
    expect(html).toContain('action="/auth/logout"');
    expect(html).toContain('>Sign out<');
  });
});
