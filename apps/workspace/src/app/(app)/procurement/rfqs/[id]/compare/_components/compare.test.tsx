// @vitest-environment jsdom
import type { RfqComparisonView } from '@bos/contracts';
import { DEFAULT_NUMBER_SYSTEMS as ns } from '@bos/locale';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { CompareCards } from './compare-cards';
import { comparisonView as view } from './compare.fixture';
import { CompareLines, diffText } from './compare-lines';

const dom = (markup: string) => {
  const host = document.createElement('div');
  host.innerHTML = markup;
  return host;
};
const rowHeads = (host: HTMLElement) =>
  [...host.querySelectorAll('th[scope="row"]')].map((th) => th.textContent);

describe('line comparison components', () => {
  it('the table shows each line per vendor, the lowest mark and Not quoted', () => {
    const host = dom(renderToStaticMarkup(<CompareLines view={view} numberSystems={ns} />));
    const text = host.textContent ?? '';
    for (const words of [
      'Unit price',
      'Line total (NPR)',
      'Against estimate',
      'Against lowest',
      'Lowest',
      'Not quoted',
      'Recommended',
    ]) {
      expect(text).toContain(words);
    }
    expect(host.querySelector('caption')?.textContent).toBe('Line comparison');
  });

  it('the summary rows show tax, warranty, terms and score, and no Score row without scores', () => {
    const host = dom(renderToStaticMarkup(<CompareLines view={view} numberSystems={ns} />));
    expect(rowHeads(host)).toEqual([
      'Subtotal',
      'Tax',
      'Total',
      'Delivery days',
      'Warranty',
      'Terms',
      'Score',
    ]);
    const unscored: RfqComparisonView = {
      ...view,
      vendors: view.vendors.map(({ score: _score, ...rest }) => rest),
    };
    const without = dom(renderToStaticMarkup(<CompareLines view={unscored} numberSystems={ns} />));
    expect(rowHeads(without)).not.toContain('Score');
    expect(diffText('-10000.00', '-10.00', ns)).toMatch(/below \(10\.00%\)$/);
    expect(diffText('0.00', '0.00', ns)).toBe('Same');
  });

  it('the phone cards show one vendor per card', () => {
    const host = dom(renderToStaticMarkup(<CompareCards view={view} numberSystems={ns} />));
    const cards = [...host.querySelectorAll('section[aria-label]')];
    expect(cards.map((c) => c.getAttribute('aria-label'))).toEqual([
      'Everest Supplies Pvt Ltd',
      'Himal Traders',
    ]);
    expect(cards[1]?.textContent).toContain('Not quoted');
  });
});
