// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const router = vi.hoisted(() => ({ pathname: '/' }));
vi.mock('next/navigation', () => ({ usePathname: () => router.pathname }));

import type { NavGroup } from '@/lib/nav';

import { fill } from '@/test/form-interactions';

import { ShellCountsProvider } from './shell-counts';
import { ShellNav, ShellNavSearch } from './shell-nav';
import {
  CollapseToggle,
  DrawerCloseButton,
  MenuButton,
  ShellFrame,
  ShellMain,
  useShellControls,
} from './shell-state';

const GROUPS = [
  {
    label: 'Work',
    items: [
      { label: 'Dashboard', href: '/', icon: 'home', phase: 'P0' },
      { label: 'Inbox', href: '/inbox', icon: 'inbox', phase: 'P1' },
    ],
  },
] as unknown as NavGroup[];

let container: HTMLDivElement;
let root: Root | undefined;
const controlsProbeRenders = vi.fn();

function ControlsProbe() {
  controlsProbeRenders();
  useShellControls();
  return null;
}

async function renderShell(mainChildren: ReactNode = <p>page</p>) {
  await act(() =>
    Promise.resolve(
      root?.render(
        <ShellFrame>
          <CollapseToggle />
          <MenuButton />
          <DrawerCloseButton />
          <ShellNavSearch />
          <ShellCountsProvider initialInbox={0} initialNotifications={0}>
            <ShellNav groups={GROUPS} />
          </ShellCountsProvider>
          <ShellMain>{mainChildren}</ShellMain>
        </ShellFrame>,
      ),
    ),
  );
}

async function click(element: HTMLElement) {
  await act(() => {
    element.click();
    return Promise.resolve();
  });
}

function typeInto(input: HTMLInputElement, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setValue?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  router.pathname = '/';
  controlsProbeRenders.mockClear();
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

describe('ShellFrame state', () => {
  it('collapse toggles the frame and the button', async () => {
    await renderShell();
    const frame = container.querySelector<HTMLElement>('[data-shell-collapsed]')!;

    expect(frame.getAttribute('data-shell-collapsed')).toBe('false');
    const collapseButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Collapse sidebar"]',
    );
    expect(collapseButton?.getAttribute('aria-expanded')).toBe('true');

    await click(
      container.querySelector<HTMLButtonElement>('button[aria-label="Collapse sidebar"]')!,
    );
    expect(frame.getAttribute('data-shell-collapsed')).toBe('true');
    const expandButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Expand sidebar"]',
    );
    expect(expandButton?.getAttribute('aria-expanded')).toBe('false');

    await click(container.querySelector<HTMLButtonElement>('button[aria-label="Expand sidebar"]')!);
    expect(frame.getAttribute('data-shell-collapsed')).toBe('false');
    expect(
      container
        .querySelector<HTMLButtonElement>('button[aria-label="Collapse sidebar"]')
        ?.getAttribute('aria-expanded'),
    ).toBe('true');
  });

  it('the menu button opens the drawer, Escape closes it and focus returns', async () => {
    await renderShell();
    const frame = container.querySelector<HTMLElement>('[data-shell-drawer]')!;
    const menuButton = container.querySelector<HTMLButtonElement>('#shell-menu-button')!;
    const closeButton = container.querySelector<HTMLButtonElement>('#shell-drawer-close')!;
    const page = Array.from(container.querySelectorAll('p')).find(
      (item) => item.textContent === 'page',
    );
    const main = page?.parentElement;

    await click(menuButton);
    expect(frame.getAttribute('data-shell-drawer')).toBe('open');
    expect(document.activeElement).toBe(closeButton);
    expect(main?.hasAttribute('inert')).toBe(true);

    await act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return Promise.resolve();
    });
    expect(frame.getAttribute('data-shell-drawer')).toBe('closed');
    expect(main?.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(menuButton);
  });

  it('the menu search filters the nav, and a nav link clears it and closes the drawer', async () => {
    await renderShell();
    const search = container.querySelector<HTMLInputElement>('input[aria-label="Search menu"]')!;
    const nav = container.querySelector<HTMLElement>('#app-navigation')!;

    await act(() => {
      typeInto(search, 'dashboard');
      return Promise.resolve();
    });
    expect(Array.from(nav.querySelectorAll('a'), (link) => link.getAttribute('href'))).toEqual([
      '/',
    ]);

    await click(container.querySelector<HTMLButtonElement>('#shell-menu-button')!);
    const dashboard = nav.querySelector<HTMLAnchorElement>('a[href="/"]')!;
    await act(() => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
      event.preventDefault();
      dashboard.dispatchEvent(event);
      return Promise.resolve();
    });

    expect(search.value).toBe('');
    expect(frameState()).toBe('closed');
    expect(nav.querySelectorAll('a')).toHaveLength(2);
  });

  it('a shell control outside the frame names the frame', () => {
    expect(() => renderToStaticMarkup(<CollapseToggle />)).toThrow(
      'Shell controls must be rendered inside <ShellFrame>.',
    );
  });

  it('typing and collapsing never change what the shell context hands out', async () => {
    await renderShell(
      <>
        <ControlsProbe />
        <p>page</p>
      </>,
    );
    const page = Array.from(container.querySelectorAll('p')).find(
      (item) => item.textContent === 'page',
    )!;
    const search = container.querySelector<HTMLInputElement>('input[aria-label="Search menu"]')!;

    await fill(search, 'a');
    await fill(search, 'ab');
    await fill(search, 'abc');
    await click(
      container.querySelector<HTMLButtonElement>('button[aria-label="Collapse sidebar"]')!,
    );
    await click(container.querySelector<HTMLButtonElement>('button[aria-label="Expand sidebar"]')!);
    await click(container.querySelector<HTMLButtonElement>('#shell-menu-button')!);
    await click(container.querySelector<HTMLButtonElement>('#shell-drawer-close')!);

    expect(controlsProbeRenders).toHaveBeenCalledTimes(1);
    expect(
      Array.from(container.querySelectorAll('p')).find((item) => item.textContent === 'page'),
    ).toBe(page);
  });
});

function frameState() {
  return container
    .querySelector<HTMLElement>('[data-shell-drawer]')
    ?.getAttribute('data-shell-drawer');
}
