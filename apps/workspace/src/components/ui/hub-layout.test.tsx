import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { HubDescription, HubLayout } from './hub-layout';

const render = (can: (permission: string) => boolean) =>
  renderToStaticMarkup(
    <HubLayout
      entryId="core.tax"
      title="Sales VAT register"
      activeHref="/invoices/vat-register"
      can={can}
      actions={<a href="/x">Go</a>}
    >
      <p>body</p>
    </HubLayout>,
  );

/** The opening tag of the first link whose text is `text`, or undefined. */
const linkTag = (html: string, text: string) => html.match(new RegExp(`<a[^>]*>${text}</a>`))?.[0];

describe('HubLayout', () => {
  it('draws the title, the actions and the page', () => {
    const html = render(() => true);
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toMatch(/<h1[^>]*>Sales VAT register<\/h1>/);
    expect(linkTag(html, 'Go')).toBeDefined();
    expect(html).toContain('<p>body</p>');
    expect(html).toContain('<main id="main"');
  });

  it('draws the tabs the person may open, in order, and marks the current one', () => {
    const html = render(() => true);
    const strip = html.match(/<nav[^>]*aria-label="Sales VAT register"[^>]*>(.*?)<\/nav>/)?.[1];
    expect(strip).toBeDefined();
    const sales = linkTag(strip ?? '', 'Sales VAT');
    const purchase = linkTag(strip ?? '', 'Purchase VAT');
    expect(sales).toContain('href="/invoices/vat-register"');
    expect(sales).toContain('aria-current="page"');
    expect(purchase).toContain('href="/payables/vat-register"');
    expect(purchase).not.toContain('aria-current');
    expect(strip?.indexOf('Sales VAT')).toBeLessThan(strip?.indexOf('Purchase VAT') ?? -1);
  });

  it('leaves out a tab the person may not open', () => {
    const html = render((p) => p === 'vat.sales.read');
    expect(linkTag(html, 'Sales VAT')).toBeDefined();
    expect(linkTag(html, 'Purchase VAT')).toBeUndefined();
  });

  it('draws no tab strip when the person may open no tab', () => {
    const html = render(() => false);
    expect(html).not.toContain('<nav');
    expect(html).toMatch(/<h1[^>]*>Sales VAT register<\/h1>/);
    expect(html).toContain('body');
  });

  it('HubDescription draws one paragraph', () => {
    expect(renderToStaticMarkup(<HubDescription>Text</HubDescription>)).toMatch(
      /^<p class="[^"]+">Text<\/p>$/,
    );
  });
});
