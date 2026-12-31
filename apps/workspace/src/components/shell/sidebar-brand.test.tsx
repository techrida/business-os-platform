// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click } from '@/test/form-interactions';

import { ShellFrame } from './shell-state';
import { SidebarBrand } from './sidebar-brand';

let container: HTMLDivElement;
let root: Root | undefined;

async function renderBrand() {
  await act(() =>
    Promise.resolve(
      root?.render(
        <ShellFrame>
          <SidebarBrand name="Business OS" />
        </ShellFrame>,
      ),
    ),
  );
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => Promise.resolve(root?.unmount()));
  root = undefined;
  container.remove();
  vi.unstubAllGlobals();
});

describe('SidebarBrand collapse and expand', () => {
  it('collapses with the toggle and expands from the brand mark button', async () => {
    await renderBrand();
    const collapse = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Collapse sidebar"]',
    );
    expect(collapse).not.toBeNull();

    await click(collapse);
    expect(container.querySelector('[data-shell-collapsed="true"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="Collapse sidebar"]')).toBeNull();
    const expand = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Expand sidebar"]',
    );
    expect(expand?.getAttribute('aria-expanded')).toBe('false');
    expect(expand?.getAttribute('aria-controls')).toBe('app-sidebar');
    expect(expand?.querySelector('[data-brand-mark]')).not.toBeNull();
    // Both the star and the open-sidebar swap icon are present for the hover/focus transition.
    expect(expand?.querySelector('svg')).not.toBeNull();
    expect(expand?.innerHTML).toContain('m14 9 3 3-3 3');

    await click(expand);
    expect(container.querySelector('[data-shell-collapsed="false"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="Collapse sidebar"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="Expand sidebar"]')).toBeNull();
  });
});
