import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ExampleBadge } from './example-badge';
import { NotReviewedBanner } from './not-reviewed-banner';

describe('Finance review marks (F00)', () => {
  it('marks an unreviewed row as Example', () => {
    expect(renderToStaticMarkup(createElement(ExampleBadge, {}))).toContain('>Example<');
    expect(renderToStaticMarkup(createElement(ExampleBadge, { reviewed: true }))).toBe('');
  });

  it('warns until an accountant reviews', () => {
    expect(renderToStaticMarkup(createElement(NotReviewedBanner, { reviewed: false }))).toContain(
      'Not reviewed by an accountant',
    );
    expect(renderToStaticMarkup(createElement(NotReviewedBanner, { reviewed: true }))).toBe('');
  });
});
