import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children?: ReactNode }) =>
    createElement('a', { href }, children),
}));

import { BooksBanner } from './books-banner';

describe('BooksBanner', () => {
  it('shows trial, unposted and review status, and stays silent when all are clear', () => {
    expect(
      renderToStaticMarkup(
        createElement(BooksBanner, { state: 'trial', unpostedEvents: 3, reviewed: false }),
      ),
    ).toContain('The books are in trial. Figures can still change.');
    const html = renderToStaticMarkup(
      createElement(BooksBanner, { state: 'trial', unpostedEvents: 3, reviewed: false }),
    );
    expect(html).toContain('3 documents are not in the books yet.');
    expect(html).toContain('href="/accounting/exceptions"');
    expect(html).toContain('Not reviewed by an accountant');
    expect(
      renderToStaticMarkup(
        createElement(BooksBanner, { state: 'live', unpostedEvents: 0, reviewed: true }),
      ),
    ).toBe('');
  });
});
