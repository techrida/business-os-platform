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
    // Each vendor owns four columns in vendor order: line 1 is lowest at the first vendor only, line 2 is
    // quoted by the first vendor and not by the second; the second quotes another quantity on line 1.
    const [line1, line2] = [...host.querySelectorAll('tbody tr')].map((tr) =>
      [...tr.querySelectorAll('td')].map((td) => td.textContent ?? ''),
    );
    expect(line1).toHaveLength(9);
    expect(line1?.[2]).toContain('Lowest');
    expect(line1?.[3]).toMatch(/below \(10\.00%\)$/);
    expect(line1?.[6]).not.toContain('Lowest');
    expect(line1?.[6]).toContain('Quantity differs: 1');
    expect(line1?.[8]).toMatch(/above$/);
    expect(line1?.[2]).not.toContain('Quantity differs');
    expect(line2).toHaveLength(6);
    expect(line2?.[5]).toBe('Not quoted');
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
    const terms = [...host.querySelectorAll('tbody tr')].find(
      (tr) => tr.querySelector('th')?.textContent === 'Terms',
    );
    expect(terms?.textContent).toContain('50% advance');
    expect(terms?.textContent).not.toContain('<p>');
  });

  it('the phone cards show one vendor per card', () => {
    const host = dom(renderToStaticMarkup(<CompareCards view={view} numberSystems={ns} />));
    const cards = [...host.querySelectorAll('section[aria-label]')];
    expect(cards.map((c) => c.getAttribute('aria-label'))).toEqual([
      'Everest Supplies Pvt Ltd',
      'Himal Traders',
    ]);
    expect(cards[1]?.textContent).toContain('Not quoted');
    expect(cards[0]?.textContent).toContain('Lowest');
    expect(cards[0]?.textContent).not.toContain('<p>');
    expect(cards[1]?.textContent).not.toContain('Lowest');
    expect(cards[1]?.textContent).toContain('Quantity differs: 1');
    expect(cards[0]?.textContent).not.toContain('Quantity differs');
  });
});
