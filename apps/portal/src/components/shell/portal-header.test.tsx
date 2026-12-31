import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/' }));

import { PortalHeader } from './portal-header';
import { ShellFrame } from './shell-state';

describe('PortalHeader', () => {
  it('shows the mobile menu control and the portal context label', () => {
    const html = renderToStaticMarkup(
      <ShellFrame>
        <PortalHeader label="Customer portal" />
      </ShellFrame>,
    );
    expect(html).toContain('<header');
    expect(html).toContain('Customer portal');
    expect(html).toMatch(/<button[^>]*aria-label="Open menu"[^>]*aria-controls="app-sidebar"/);
  });
});
