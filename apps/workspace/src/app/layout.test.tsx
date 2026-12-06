import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/components/ui/toast', () => ({ WorkspaceToaster: () => null }));

const { default: RootLayout } = await import('./layout');

describe('the root layout', () => {
  it('the root layout preloads the font', () => {
    const html = renderToStaticMarkup(<RootLayout>x</RootLayout>);
    expect(html).toContain('rel="preload"');
    expect(html).toContain('as="font"');
    expect(html).toContain('.woff2');
  });
});
