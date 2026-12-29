import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { nextSort, SortableHeader } from './sortable-header';

const render = (props: Partial<Parameters<typeof SortableHeader>[0]> = {}) =>
  renderToStaticMarkup(
    <table>
      <thead>
        <tr>
          <SortableHeader
            label="Customer"
            sortKey="customer"
            pathname="/quotations"
            params={{ status: ['draft', 'sent'], q: 'himal', rows: '10', page: '3', offset: '10' }}
            {...props}
          />
        </tr>
      </thead>
    </table>,
  );

describe('SortableHeader', () => {
  it('toggles unsorted to ascending, ascending to descending and descending back to ascending', () => {
    expect(nextSort(undefined, 'asc', 'customer')).toEqual({ key: 'customer', dir: 'asc' });
    expect(nextSort('customer', 'asc', 'customer')).toEqual({ key: 'customer', dir: 'desc' });
    expect(nextSort('customer', 'desc', 'customer')).toEqual({ key: 'customer', dir: 'asc' });
    expect(nextSort('number', 'desc', 'customer')).toEqual({ key: 'customer', dir: 'asc' });
  });

  it('marks an unsorted column none, links it ascending and keeps every other query param', () => {
    const html = render({ sort: 'number', dir: 'desc' });
    expect(html).toContain('aria-sort="none"');
    expect(html).toContain('aria-label="Sort by Customer, ascending"');
    expect(html).toContain(
      'href="/quotations?status=draft&amp;status=sent&amp;q=himal&amp;rows=10&amp;sort=customer&amp;dir=asc"',
    );
    expect(html).not.toContain('page=');
    expect(html).not.toContain('offset=');
  });

  it('marks the active column ascending and links it descending', () => {
    const html = render({ sort: 'customer', dir: 'asc' });
    expect(html).toContain('aria-sort="ascending"');
    expect(html).toContain('aria-label="Sort by Customer, descending"');
    expect(html).toContain('sort=customer&amp;dir=desc');
    expect(html).toContain('viewBox="0 0 24 24"');
  });

  it('marks the active column descending and links it back to ascending', () => {
    const html = render({ sort: 'customer', dir: 'desc' });
    expect(html).toContain('aria-sort="descending"');
    expect(html).toContain('aria-label="Sort by Customer, ascending"');
    expect(html).toContain('sort=customer&amp;dir=asc');
  });

  it('renders a pinned header when asked', () => {
    const html = render({ align: 'end', pinned: true });
    expect(html).toMatch(/<th[^>]*data-pinned=""/);
  });

  it('keeps the visible label apart from the screen-reader action', () => {
    const html = render();
    expect(html).toContain('<span>Customer</span>');
    expect(html).not.toContain('sr-only');
  });
});
