import { describe, expect, it } from 'vitest';

import { stripHtml } from './pm-work-items.service';

/** The regex stripHtml used before it became one pass; its results are the reference. */
function regexStrip(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(
      /&(?:nbsp|amp|lt|gt|quot|#39);/g,
      (e) =>
        ({ '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" })[
          e
        ] ?? e,
    )
    .replace(/\s+/g, ' ')
    .trim();
}

describe('stripHtml', () => {
  it.each([
    '<p>Hello <b>world</b></p>',
    'a < b and c > d',
    '<a<b>c',
    'text with no tags',
    'unclosed <tag and more',
    '<<>>',
    '<p>Tom &amp; Jerry&nbsp;&lt;3</p>',
    '',
    '>only close',
  ])('matches the tag regex on %j', (html) => {
    expect(stripHtml(html)).toBe(regexStrip(html));
  });

  it('stays linear on many unclosed tags', () => {
    const hostile = '<'.repeat(200_000) + 'r'.repeat(10);
    const started = performance.now();
    expect(stripHtml(hostile)).toBe(hostile);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
