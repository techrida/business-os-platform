// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { mountForm } from '@/test/form-interactions';

import { ProjectTabs } from './project-tabs';

let pathname = '/projects/p1';
vi.mock('next/navigation', () => ({ usePathname: () => pathname }));

const tabs = [
  { label: 'Overview', suffix: '' },
  { label: 'Budget', suffix: '/budget' },
];
let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

async function mount(path: string) {
  pathname = path;
  mounted = await mountForm(<ProjectTabs id="p1" tabs={tabs} />);
  return mounted;
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
});

it('renders only the tabs it is given, with project links', async () => {
  const view = await mount('/projects/p1');
  const links = Array.from(
    view.container.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Project sections"] a'),
  );
  expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
    ['Overview', '/projects/p1'],
    ['Budget', '/projects/p1/budget'],
  ]);
  expect(links.some((link) => link.textContent === 'UAT')).toBe(false);
});

it('marks the tab of a nested page active, and Overview only on the project page', async () => {
  let view = await mount('/projects/p1/budget/x');
  let links = Array.from(
    view.container.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Project sections"] a'),
  );
  expect(links.find((link) => link.textContent === 'Budget')?.getAttribute('aria-current')).toBe(
    'page',
  );

  await view.unmount();
  mounted = undefined;
  view = await mount('/projects/p1');
  links = Array.from(
    view.container.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Project sections"] a'),
  );
  expect(links.find((link) => link.textContent === 'Overview')?.getAttribute('aria-current')).toBe(
    'page',
  );
});
