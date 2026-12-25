// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm, settle } from '@/test/form-interactions';
import {
  clampSidebarWidth,
  TUTORIAL_SIDEBAR_STORAGE_KEY,
  TutorialSidebar,
} from './tutorial-sidebar';
import type { GuidePayload } from './types';

let pathname = '/leads';
let searchString = '';

vi.mock('next/navigation', () => ({
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(searchString),
}));

const fetchMock = vi.fn<typeof fetch>();

const createLead: GuidePayload = {
  slug: 'workspace/crm/leads/create-a-lead',
  title: 'How to create a new lead',
  description: 'Capture a new customer inquiry with NPR estimate and BS follow-up date.',
  type: 'how-to',
  app: 'workspace',
  estimatedMinutes: 2,
  roles: ['sales'],
  permissions: ['leads.create'],
  appRoute: '/leads/new',
  docsUrl: '/docs/workspace/crm/leads/create-a-lead',
  demo: {
    webmSrc: '/api/docs-media/workspace/crm/leads/create-a-lead/demo.webm',
    mp4Src: '/api/docs-media/workspace/crm/leads/create-a-lead/demo.mp4',
    posterSrc: '/api/docs-media/workspace/crm/leads/create-a-lead/poster.webp',
    durationSec: 6.67,
    caption: 'Create a lead in the demo tenant.',
    chapters: [{ step: 1, label: 'Open Leads', startSec: 0 }],
  },
  steps: [
    {
      id: 'open-leads',
      title: 'Open Leads and click + Add lead',
      summary: 'From the left sidebar, select Leads and click Add lead.',
      uiTargets: ['CRM → Leads', '+ Add lead'],
      callout: { tone: 'info', title: 'Tip: check by PAN first', body: 'The search matches PAN.' },
      shot: {
        id: 'open-leads',
        src: '/api/docs-media/workspace/crm/leads/create-a-lead/open-leads.webp',
        alt: 'Leads page with the Add lead button',
        caption: 'Open CRM → Leads and start a new inquiry.',
        width: 1280,
        height: 683,
        annotations: [
          {
            id: 'btn-add-lead',
            stepNumber: 2,
            label: 'Add lead action',
            xPct: 88.88,
            yPct: 13.62,
            wPct: 8.31,
            hPct: 7.03,
          },
        ],
      },
    },
    {
      id: 'fill-basics',
      title: 'Fill in Lead basics',
      summary: 'Enter a title and the estimated NPR value.',
    },
  ],
  blockedIssues: [
    { question: 'Why can I not save?', answer: 'A required field is missing.' },
    { question: 'Why is the follow-up date rejected?', answer: 'Pick a valid BS date.' },
  ],
};

const boardFlow: GuidePayload = {
  slug: 'workspace/crm/leads/how-to-move-a-lead-on-the-board',
  title: 'How to move a lead on the board',
  description: 'Drag a lead card to its new stage on the board.',
  type: 'how-to',
  app: 'workspace',
  estimatedMinutes: 3,
  roles: ['sales'],
  permissions: [],
  appRoute: '/leads?view=board',
  docsUrl: '/docs/workspace/crm/leads/how-to-move-a-lead-on-the-board',
  steps: [
    {
      id: 'drag-card',
      title: 'Drag a lead card',
      summary: 'Pick up the card and drop it on another column.',
    },
  ],
  blockedIssues: [],
};

const mounted: Array<{ unmount: () => Promise<void> }> = [];

async function render(node = <TutorialSidebar app="workspace" />) {
  const view = await mountForm(node);
  mounted.push(view);
  await settle();
  return view;
}

function jsonGuides(guides: GuidePayload[]): Response {
  return Response.json({ guides });
}

async function openTutorial(container: HTMLElement) {
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Tutorial"]');
  expect(trigger).not.toBeNull();
  await click(trigger);
}

function key(element: Element, keyName: string) {
  return act(() => {
    element.dispatchEvent(
      new KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true }),
    );
    return Promise.resolve();
  });
}

function fire(target: EventTarget, event: Event) {
  return act(() => {
    target.dispatchEvent(event);
    return Promise.resolve();
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  pathname = '/leads';
  searchString = '';
  window.localStorage.clear();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(async () => {
  while (mounted.length > 0) {
    await mounted.pop()?.unmount();
  }
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('TutorialSidebar', () => {
  it('renders nothing when zero guides match or while loading', async () => {
    let resolveFetch: (value: Response) => void = () => undefined;
    fetchMock.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveFetch = resolve;
      }),
    );
    const view = await render();
    expect(view.container.querySelector('button[aria-label="Tutorial"]')).toBeNull();
    expect(view.container.textContent).toBe('');

    resolveFetch(jsonGuides([]));
    await settle();
    expect(view.container.querySelector('button[aria-label="Tutorial"]')).toBeNull();
  });

  it('shows a compact Tutorial trigger and fetches guides for the route and view', async () => {
    pathname = '/leads';
    searchString = 'view=board';
    fetchMock.mockResolvedValue(jsonGuides([boardFlow]));
    const view = await render();

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/docs-guide?route=%2Fleads&view=board',
      expect.objectContaining({ headers: { accept: 'application/json' } }),
    );
    const trigger = view.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Tutorial"]',
    );
    expect(trigger).not.toBeNull();
    expect(trigger?.getAttribute('aria-expanded')).toBe('false');
    expect(trigger?.textContent).toContain('Tutorial');
  });

  it('opens multi-flow guides on the Flows tab and switches to Guide when a flow is picked', async () => {
    fetchMock.mockResolvedValue(jsonGuides([createLead, boardFlow]));
    const view = await render();
    await openTutorial(view.container);

    const aside = view.container.querySelector('aside#tutorial-sidebar');
    expect(aside).not.toBeNull();
    expect(aside?.getAttribute('data-app')).toBe('workspace');

    const tablist = view.container.querySelector('[role="tablist"]');
    expect(tablist).not.toBeNull();
    const tabs = [...view.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Flows', 'Guide']);
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('false');

    const flowsPanel = view.container.querySelector('#tutorial-panel-flows');
    expect(flowsPanel?.textContent).toContain('How to create a new lead');
    expect(flowsPanel?.textContent).toContain('Capture a new customer inquiry');
    expect(flowsPanel?.textContent).toContain('2 min');
    expect(flowsPanel?.textContent).toContain('Video');
    expect(flowsPanel?.textContent).toContain('How to move a lead on the board');
    expect(flowsPanel?.textContent).toContain('3 min');

    const secondFlow = view.container.querySelector<HTMLButtonElement>(
      'button[data-guide-slug="workspace/crm/leads/how-to-move-a-lead-on-the-board"]',
    );
    await click(secondFlow);

    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');
    const guidePanel = view.container.querySelector('#tutorial-panel-guide');
    expect(guidePanel?.textContent).toContain('How to move a lead on the board');
    expect(guidePanel?.textContent).toContain('Step 1: Drag a lead card');
    expect(guidePanel?.textContent).not.toContain('How to create a new lead');

    await click(tabs[0] ?? null);
    expect(view.container.querySelector('#tutorial-panel-flows')).not.toBeNull();
  });

  it('shows a single guide directly with no tab switcher, video, accordion, annotations and common issues', async () => {
    fetchMock.mockResolvedValue(jsonGuides([createLead]));
    const view = await render();
    await openTutorial(view.container);

    expect(view.container.querySelector('[role="tablist"]')).toBeNull();
    expect(view.container.querySelector('#tutorial-tab-flows')).toBeNull();

    const video = view.container.querySelector('video');
    expect(video).not.toBeNull();
    expect(video?.hasAttribute('controls')).toBe(true);
    expect(video?.hasAttribute('playsinline')).toBe(true);
    expect(video?.getAttribute('preload')).toBe('metadata');
    expect(video?.getAttribute('poster')).toBe(
      '/api/docs-media/workspace/crm/leads/create-a-lead/poster.webp',
    );
    const sources = [...view.container.querySelectorAll('video source')].map((source) => ({
      src: source.getAttribute('src'),
      type: source.getAttribute('type'),
    }));
    expect(sources).toEqual([
      {
        src: '/api/docs-media/workspace/crm/leads/create-a-lead/demo.webm',
        type: 'video/webm',
      },
      {
        src: '/api/docs-media/workspace/crm/leads/create-a-lead/demo.mp4',
        type: 'video/mp4',
      },
    ]);

    const stepHeaders = [
      ...view.container.querySelectorAll<HTMLButtonElement>('[aria-controls^="tutorial-step-"]'),
    ];
    expect(stepHeaders.map((header) => header.textContent?.replaceAll('▾', '').trim())).toEqual([
      'Step 1: Open Leads and click + Add lead',
      'Step 2: Fill in Lead basics',
    ]);
    expect(stepHeaders[0]?.getAttribute('aria-expanded')).toBe('true');
    expect(stepHeaders[1]?.getAttribute('aria-expanded')).toBe('false');
    expect(view.container.querySelector('#tutorial-step-open-leads')).not.toBeNull();
    expect(view.container.querySelector('#tutorial-step-fill-basics')).toBeNull();

    const callout = view.container.querySelector<HTMLElement>('[data-tone="info"]');
    expect(callout?.textContent).toContain('Tip: check by PAN first');
    expect(callout?.textContent).toContain('The search matches PAN.');

    const annotation = view.container.querySelector<HTMLElement>(
      '[data-annotation-id="btn-add-lead"]',
    );
    expect(annotation).not.toBeNull();
    expect(annotation?.style.left).toBe('88.88%');
    expect(annotation?.style.top).toBe('13.62%');
    expect(annotation?.style.width).toBe('8.31%');
    expect(annotation?.style.height).toBe('7.03%');
    expect(annotation?.textContent).toBe('2');
    expect(annotation?.getAttribute('aria-label')).toBe('Add lead action');

    const shot = view.container.querySelector<HTMLImageElement>(
      'img[alt="Leads page with the Add lead button"]',
    );
    expect(shot?.getAttribute('src')).toBe(
      '/api/docs-media/workspace/crm/leads/create-a-lead/open-leads.webp',
    );

    // Single-open accordion: opening step 2 closes step 1, and clicking the open one closes it.
    await click(stepHeaders[1] ?? null);
    expect(stepHeaders[0]?.getAttribute('aria-expanded')).toBe('false');
    expect(stepHeaders[1]?.getAttribute('aria-expanded')).toBe('true');
    expect(view.container.querySelector('#tutorial-step-open-leads')).toBeNull();
    expect(view.container.querySelector('#tutorial-step-fill-basics')).not.toBeNull();

    await click(stepHeaders[1] ?? null);
    expect(stepHeaders[1]?.getAttribute('aria-expanded')).toBe('false');
    expect(view.container.querySelector('#tutorial-step-fill-basics')).toBeNull();

    const commonIssues = view.container.querySelector('[aria-label="Common issues"]');
    expect(commonIssues?.textContent).toContain('Common issues');
    const details = [...(commonIssues?.querySelectorAll('details') ?? [])];
    expect(details).toHaveLength(2);
    expect(details[0]?.querySelector('summary')?.textContent).toBe('Why can I not save?');
    expect(details[0]?.querySelector('p')?.textContent).toBe('A required field is missing.');
    expect(view.container.textContent).not.toContain('Related tasks');

    const docsLink = view.container.querySelector<HTMLAnchorElement>('a[target="_blank"]');
    expect(docsLink?.textContent).toBe('Full docs ↗');
    expect(docsLink?.getAttribute('href')).toBe('/docs/workspace/crm/leads/create-a-lead');
    expect(docsLink?.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('resizes by dragging the separator, clamps the width, persists it and restores it', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(jsonGuides([createLead])));
    const view = await render();
    await openTutorial(view.container);

    const separator = view.container.querySelector<HTMLElement>('[role="separator"]');
    expect(separator?.getAttribute('aria-orientation')).toBe('vertical');
    expect(separator?.getAttribute('aria-label')).toBe('Resize tutorial sidebar');
    expect(separator?.getAttribute('aria-valuemin')).toBe('320');
    expect(separator?.getAttribute('aria-valuemax')).toBe('640');
    expect(separator?.getAttribute('aria-valuenow')).toBe('400');
    expect(separator?.tabIndex).toBe(0);

    const sidebar = view.container.querySelector<HTMLElement>('aside');
    expect(sidebar?.style.getPropertyValue('--tutorial-sidebar-width')).toBe('400px');

    await (async () => {
      if (!separator) throw new Error('Missing separator');
      await fire(
        separator,
        new MouseEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          clientX: 800,
          button: 0,
        }),
      );
      await fire(window, new MouseEvent('pointermove', { clientX: 700, bubbles: true }));
      await settle();
    })();
    expect(sidebar?.style.getPropertyValue('--tutorial-sidebar-width')).toBe('500px');
    expect(separator?.getAttribute('aria-valuenow')).toBe('500');
    expect(window.localStorage.getItem(TUTORIAL_SIDEBAR_STORAGE_KEY)).toBe('500');

    await fire(window, new MouseEvent('pointerup', { bubbles: true }));
    // Dragging far left clamps at 640.
    if (separator) {
      await fire(
        separator,
        new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 800, button: 0 }),
      );
      await fire(window, new MouseEvent('pointermove', { clientX: 0, bubbles: true }));
      await settle();
    }
    expect(sidebar?.style.getPropertyValue('--tutorial-sidebar-width')).toBe('640px');
    expect(window.localStorage.getItem(TUTORIAL_SIDEBAR_STORAGE_KEY)).toBe('640');

    await fire(window, new MouseEvent('pointerup', { bubbles: true }));
    // Dragging far right clamps at 320.
    if (separator) {
      await fire(
        separator,
        new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 800, button: 0 }),
      );
      await fire(window, new MouseEvent('pointermove', { clientX: 5000, bubbles: true }));
      await settle();
    }
    expect(sidebar?.style.getPropertyValue('--tutorial-sidebar-width')).toBe('320px');
    expect(window.localStorage.getItem(TUTORIAL_SIDEBAR_STORAGE_KEY)).toBe('320');

    await fire(window, new MouseEvent('pointerup', { bubbles: true }));
    await view.unmount();
    mounted.pop();

    window.localStorage.setItem(TUTORIAL_SIDEBAR_STORAGE_KEY, '520');
    const restored = await render();
    await openTutorial(restored.container);
    const restoredSidebar = restored.container.querySelector<HTMLElement>('aside');
    expect(restoredSidebar?.style.getPropertyValue('--tutorial-sidebar-width')).toBe('520px');
  });

  it('supports keyboard resizing with the arrow keys and clamps it', async () => {
    fetchMock.mockResolvedValue(jsonGuides([createLead]));
    const view = await render();
    await openTutorial(view.container);
    const separator = view.container.querySelector<HTMLElement>('[role="separator"]');
    const sidebar = view.container.querySelector<HTMLElement>('aside');

    await (async () => {
      if (separator) await key(separator, 'ArrowRight');
    })();
    expect(sidebar?.style.getPropertyValue('--tutorial-sidebar-width')).toBe('380px');
    expect(separator?.getAttribute('aria-valuenow')).toBe('380');

    await (async () => {
      if (separator) await key(separator, 'ArrowLeft');
    })();
    expect(sidebar?.style.getPropertyValue('--tutorial-sidebar-width')).toBe('400px');

    if (separator) {
      for (let index = 0; index < 30; index += 1) await key(separator, 'ArrowLeft');
    }
    expect(sidebar?.style.getPropertyValue('--tutorial-sidebar-width')).toBe('640px');

    if (separator) {
      for (let index = 0; index < 40; index += 1) await key(separator, 'ArrowRight');
    }
    expect(sidebar?.style.getPropertyValue('--tutorial-sidebar-width')).toBe('320px');
  });

  it('closes the sheet with the close button and Escape', async () => {
    fetchMock.mockResolvedValue(jsonGuides([createLead]));
    const view = await render();
    await openTutorial(view.container);
    expect(view.container.querySelector('aside')).not.toBeNull();

    await click(view.container.querySelector('button[aria-label="Close tutorial"]'));
    expect(view.container.querySelector('aside')).toBeNull();

    await openTutorial(view.container);
    expect(view.container.querySelector('aside')).not.toBeNull();
    await fire(document, new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    expect(view.container.querySelector('aside')).toBeNull();
  });

  it('keeps the mobile icon-only button accessible and hides the label visually below 1024px', () => {
    const css = readFileSync(
      join(process.cwd(), 'src/components/tutorial/tutorial-sidebar.module.css'),
      'utf8',
    );
    expect(css).toContain('@media (max-width: 1023.98px)');
    expect(css).toContain('clip: rect(0 0 0 0)');
    expect(css).toContain('border-radius: var(--radius-full)');
  });

  it('clamps widths to 320..640 with a 400 default', () => {
    expect(clampSidebarWidth(250)).toBe(320);
    expect(clampSidebarWidth(400)).toBe(400);
    expect(clampSidebarWidth(900)).toBe(640);
    expect(clampSidebarWidth(Number.NaN)).toBe(400);
  });
});
