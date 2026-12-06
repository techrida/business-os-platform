import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';

import { QuotationRevisions } from './quotation-revisions';

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

it('lists earlier revisions read-only', () => {
  const html = renderToStaticMarkup(
    <QuotationRevisions
      vendorName="Acme"
      rows={[
        {
          id: '11111111-1111-4111-8111-111111111111',
          revisionNo: 1,
          recordedAtText: '9 Nov 2026, 09:45',
          totalText: 'Rs 1,000.00',
        },
      ]}
    />,
  );
  expect(html).toMatch(/<details[\s>]/);
  expect(html).toMatch(/<summary>Earlier revisions from Acme \(1\)<\/summary>/);
  const items = [...html.matchAll(/<li>(.*?)<\/li>/g)].map((m) => text(m[1] ?? ''));
  expect(items).toHaveLength(1);
  expect(items[0]).toMatch(/^Revision 1:/);
  expect(items[0]).toBe(
    'Revision 1: Rs 1,000.00, recorded 9 Nov 2026, 09:45. Replaced, kept read-only.',
  );
  expect(renderToStaticMarkup(<QuotationRevisions vendorName="Acme" rows={[]} />)).toBe('');
});
