// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { renderToStaticMarkup, renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { Breadcrumb, Page } from '@/components/ui/page';
import { BreadcrumbProvider } from './breadcrumb-slot';

vi.mock('@/app/(app)/notifications-bell', () => ({ NotificationsBell: () => null }));
vi.mock('./global-search/global-search', () => ({ GlobalSearch: () => null }));
vi.mock('./shell-state', () => ({ MenuButton: () => null }));

const { Header } = await import('./header');

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

describe('the workspace header', () => {
  it('provides a breadcrumb slot and retains sign out', () => {
    const html = renderToStaticMarkup(<Header />);
    expect(html).toContain('data-breadcrumb-slot');
    expect(html).toContain('Sign out');
    expect(html).not.toContain('Finance');
  });

  it('moves the trail into the header, replaces it on navigation, and clears it without a trail', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const render = async (label?: string) => {
      await act(() =>
        Promise.resolve(
          root.render(
            <BreadcrumbProvider>
              <Header />
              <Page>
                {label ? (
                  <Breadcrumb items={[{ label: 'Projects', href: '/projects' }, { label }]} />
                ) : (
                  <p>Home</p>
                )}
              </Page>
            </BreadcrumbProvider>,
          ),
        ),
      );
    };
    try {
      await render('P-1');
      expect(container.querySelector('header nav[aria-label="Breadcrumb"]')?.textContent).toBe(
        'ProjectsP-1',
      );
      expect(container.querySelector('main nav')).toBeNull();
      await render('P-2');
      expect(container.querySelector('header [aria-current="page"]')?.textContent).toBe('P-2');
      await render();
      expect(container.querySelector('header nav')).toBeNull();
    } finally {
      await act(() => Promise.resolve(root.unmount()));
      container.remove();
    }
  });

  it('hydrates SSR markup without recoverable hydration errors', async () => {
    const tree = (
      <BreadcrumbProvider>
        <Header />
        <Page>
          <Breadcrumb
            items={[{ label: 'Sales handovers', href: '/handovers' }, { label: 'SO-1' }]}
          />
          <p>Return reason</p>
        </Page>
      </BreadcrumbProvider>
    );
    const container = document.createElement('div');
    container.innerHTML = renderToString(tree);
    document.body.append(container);
    const recoverable: unknown[] = [];
    let root: ReturnType<typeof hydrateRoot> | null = null;
    try {
      await act(() => {
        root = hydrateRoot(container, tree, {
          onRecoverableError: (error) => {
            recoverable.push(error);
          },
        });
        return Promise.resolve();
      });
      expect(recoverable).toEqual([]);
      expect(container.querySelector('header nav[aria-label="Breadcrumb"]')?.textContent).toBe(
        'Sales handoversSO-1',
      );
      expect(container.querySelectorAll('main p')).toHaveLength(1);
    } finally {
      await act(() => Promise.resolve(root?.unmount()));
      container.remove();
    }
  });

  it('keeps standalone breadcrumbs in place outside the shell', () => {
    expect(renderToStaticMarkup(<Breadcrumb items={[{ label: 'Projects' }]} />)).toContain(
      'aria-current="page"',
    );
  });
});
