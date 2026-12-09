import type { ReactNode } from 'react';
import { connection } from 'next/server';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/server', () => ({ connection: vi.fn(() => Promise.resolve()) }));
vi.mock('@/components/ui/toast', () => ({ WorkspaceToaster: () => null }));
vi.mock('@/components/ui/tooltip', () => ({
  TooltipProvider: ({ children }: { children: ReactNode }) => children,
}));

const { default: RootLayout } = await import('./layout');

describe('the root layout', () => {
  it('the root layout preloads the font', async () => {
    const html = renderToStaticMarkup(await RootLayout({ children: 'x' }));
    expect(html).toContain('rel="preload"');
    expect(html).toContain('as="font"');
    expect(html).toContain('.woff2');
  });

  it('renders every page per request', async () => {
    vi.mocked(connection).mockClear();
    await RootLayout({ children: null });
    expect(connection).toHaveBeenCalledTimes(1);
  });
});
