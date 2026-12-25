// @vitest-environment jsdom
import { DEFAULT_ROLE_PERMISSIONS, type AccessScope, type Permission } from '@bos/contracts';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { click, fill, mountForm } from '@/test/form-interactions';
import { PmBoardClient } from './pm-board-client';
import { pmCapabilities } from './pm-capabilities';
import { PmGanttView } from './pm-gantt-view';
import {
  PM_ONLY_ASSIGN_REASON,
  parsePmFilterSearchParams,
  serializePmFilters,
} from './pm-view-model';
import type { PmBoardInitialData, PmWorkItemDto } from './pm-types';

vi.mock('server-only', () => ({}));

type DragData = Record<string | symbol, unknown>;
type DropEvent = {
  source: { data: DragData };
  location: { current: { dropTargets: { data: DragData }[] } };
};

// JSDOM has no native drag session. Keep the real card data, hitbox, drop handler and request.
const adapter = vi.hoisted(() => ({
  sources: new Map<HTMLElement, () => DragData>(),
  targets: new Map<
    HTMLElement,
    (args: { input: { clientX: number; clientY: number } }) => DragData
  >(),
  monitors: new Set<(event: DropEvent) => void>(),
}));
vi.mock('@atlaskit/pragmatic-drag-and-drop/element/adapter', () => ({
  draggable({ element, getInitialData }: { element: HTMLElement; getInitialData: () => DragData }) {
    adapter.sources.set(element, getInitialData);
    return () => adapter.sources.delete(element);
  },
  dropTargetForElements({
    element,
    getData,
  }: {
    element: HTMLElement;
    getData: (args: { input: { clientX: number; clientY: number } }) => DragData;
  }) {
    adapter.targets.set(element, getData);
    return () => adapter.targets.delete(element);
  },
  monitorForElements({ onDrop }: { onDrop: (event: DropEvent) => void }) {
    adapter.monitors.add(onDrop);
    return () => adapter.monitors.delete(onDrop);
  },
}));

const projectId = '00000000-0000-4000-8000-000000000001';
const todoId = '00000000-0000-4000-8000-000000000002';
const reviewId = '00000000-0000-4000-8000-000000000003';
const timestamp = '2026-11-30T09:00:00Z';
const team = [
  { userId: 'owner', displayName: 'Rina', jobTitle: null, department: null, projectRole: 'Lead' },
  { userId: 'staff', displayName: 'Mira', jobTitle: null, department: null, projectRole: 'Editor' },
];

function item(
  id: string,
  name: string,
  sequenceId: number,
  sortOrder: number,
  stateId: string,
): PmWorkItemDto {
  return {
    id,
    name,
    sequenceId,
    sortOrder,
    stateId,
    projectId,
    descriptionHtml: '',
    priority: 'none',
    startDate: null,
    targetDate: null,
    parentId: null,
    milestoneId: null,
    cycleId: null,
    estimateHours: null,
    assigneeUserIds: ['owner'],
    labelIds: [],
    completedAt: null,
    version: 7,
    updatedAt: timestamp,
  };
}

function board(
  manager = true,
  status: 'active' | 'completed' | 'cancelled' = 'active',
): PmBoardInitialData {
  return {
    project: {
      id: projectId,
      name: 'Launch',
      code: 'PRJ',
      status,
      origin: 'manual',
      type: 'software',
      businessCategory: null,
      customerPartyId: 'customer',
      customerContactId: null,
      salesOrderId: null,
      quotationId: null,
      handoverId: null,
      projectManagerUserId: 'owner',
      departmentId: null,
      scope: '',
      plannedStart: null,
      plannedEnd: null,
      contractValue: '0',
      currency: 'NPR',
      contractValueNpr: '0',
      baselineBudgetApprovedAt: null,
      planVersion: 1,
      cancelledAt: null,
      cancelReason: null,
      team: team.map(({ userId, projectRole }) => ({
        userId,
        projectRole,
        joinedOn: '2026-11-01',
      })),
      closure: [],
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    workItems: [
      item('draft', 'Write outline', 1, 40, todoId),
      item('first', 'Check draft', 2, 80, reviewId),
      item('last', 'Publish notes', 3, 220, reviewId),
    ],
    states: [
      {
        id: todoId,
        name: 'To do',
        group: 'unstarted',
        sequence: 1,
        isDefault: true,
        projectId,
        color: '#334455',
      },
      {
        id: reviewId,
        name: 'Review',
        group: 'started',
        sequence: 2,
        isDefault: false,
        projectId,
        color: '#667788',
      },
    ],
    labels: [],
    cycles: [],
    milestones: [],
    views: [],
    team,
    billingSchedule: null,
    sharedDocuments: [],
    portalComments: [],
    capabilities: {
      currentUserId: manager ? 'owner' : 'staff',
      isProjectManager: manager,
      projectEditable: status === 'active',
      canWriteWorkItems: manager,
      canProgressWorkItems: true,
      canMoveWorkItems: true,
      canAssignOnCreate: true,
      canAssignWorkItems: true,
      canWriteViews: true,
      canWriteMilestones: manager,
      canWriteCycles: manager,
      workItemUploads: 'every_item',
      canShareDocuments: true,
    },
  };
}

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;
const fetchMock = vi.fn<typeof fetch>();
const workPath = `/api/pm/projects/${projectId}/work-items`;

function requestUrl(input: Parameters<typeof fetch>[0]) {
  return typeof input === 'string' ? input : 'url' in input ? input.url : input.href;
}

function jsonBody(init: RequestInit | undefined): unknown {
  if (typeof init?.body !== 'string') throw new Error('Expected a JSON request body');
  return JSON.parse(init.body);
}

async function mount(data = board(), initialQuery = '') {
  fetchMock.mockImplementation((input) => {
    const url = requestUrl(input);
    if (url.endsWith('/comments')) return Promise.resolve(Response.json([]));
    if (url.includes('/work-items/') && url.endsWith('/documents'))
      return Promise.resolve(Response.json([]));
    if (url.includes('/work-items/') && url.endsWith('/relations'))
      return Promise.resolve(Response.json([]));
    if (url.startsWith(workPath + '?') || url === workPath)
      return Promise.resolve(Response.json(data.workItems));
    return Promise.reject(new Error('Unexpected request: ' + url));
  });
  mounted = await mountForm(<PmBoardClient initialData={data} initialQuery={initialQuery} />);
}

function button(text: string | RegExp, root: ParentNode = document): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].find((element) => {
    const label = element.textContent?.trim() ?? '';
    return typeof text === 'string' ? label === text : text.test(label);
  });
  if (!found) throw new Error('Missing button: ' + String(text));
  return found;
}

it('leaves the project shell and navigation to the shared layout', async () => {
  await mount();
  expect(document.querySelector('main, h1, nav[aria-label="Project navigation"]')).toBeNull();
  expect(button(/New work item/i)).toBeDefined();
});

it.each(['founder', 'pmo', 'member'] as const)(
  'lets a non-manager %s create work items with write reach',
  async (role) => {
    const data = board(false);
    const grants =
      role === 'member'
        ? new Map<Permission, AccessScope>([
            ['pm.work_item.read', 'own'],
            ['pm.work_item.write', 'own'],
          ])
        : new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role]) as [Permission, AccessScope][]);
    data.capabilities = pmCapabilities(grants, {
      currentUserId: 'staff',
      isProjectManager: false,
      onProject: role === 'member',
      projectEditable: true,
    });
    expect(data.capabilities.canWriteWorkItems).toBe(true);
    await mount(data);
    const create = button('New work item');
    expect(create.disabled).toBe(false);
    await click(create);
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(button('Create work item', dialog).disabled).toBe(false);
    expect(dialog.querySelector<HTMLInputElement>('input[role="combobox"]')?.disabled).toBe(
      role === 'member',
    );
    await fill(dialog.querySelector('input[name="name"]'), 'New project work');
    fetchMock.mockResolvedValueOnce(
      Response.json({
        ...item('new', 'New project work', 4, 240, todoId),
        assigneeUserIds: [],
      }),
    );
    await click(button('Create work item', dialog));
    const writes = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(writes).toHaveLength(1);
    expect(requestUrl(writes[0]![0])).toBe(workPath);
    expect(jsonBody(writes[0]![1])).toMatchObject({
      name: 'New project work',
      assigneeUserIds: [],
    });
    expect(button('New project work')).toBeDefined();
  },
);

it('lets a non-manager writer quick-add items and add sub-items, but not reassign existing items', async () => {
  const data = board(false);
  data.capabilities = pmCapabilities(
    new Map<Permission, AccessScope>([
      ['pm.work_item.write', 'all'],
      ['pm.work_item.assign', 'all'],
    ]),
    { currentUserId: 'staff', isProjectManager: false, onProject: false, projectEditable: true },
  );
  await mount(data);
  const column = document.querySelector<HTMLElement>('section[aria-label="To do"]')!;
  await click(button('Add item', column));
  await fill(column.querySelector('input[aria-label="New item in To do"]'), 'Quick item');
  fetchMock.mockResolvedValueOnce(Response.json(item('quick', 'Quick item', 4, 240, todoId)));
  await click(button('Add', column));
  const drawer = await openDrawer();
  expect(drawer.querySelector<HTMLInputElement>('input[role="combobox"]')?.disabled).toBe(true);
  await fill(drawer.querySelector('input[aria-label="Sub-item title"]'), 'Child item');
  fetchMock.mockResolvedValueOnce(
    Response.json({
      ...item('child', 'Child item', 5, 280, todoId),
      parentId: 'draft',
    }),
  );
  await click(button('Add sub-item', drawer));
  const writes = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(writes.map(([url, init]) => [requestUrl(url), jsonBody(init)])).toEqual([
    [workPath, { stateId: todoId, name: 'Quick item' }],
    [workPath, { name: 'Child item', parentId: 'draft' }],
  ]);
});

it.each([true, false])(
  'disables every creation entry point without write reach (manager=%s)',
  async (manager) => {
    const data = board(manager);
    data.capabilities = pmCapabilities(
      new Map<Permission, AccessScope>(manager ? [] : [['pm.work_item.write', 'own']]),
      {
        currentUserId: 'staff',
        isProjectManager: manager,
        onProject: manager,
        projectEditable: true,
      },
    );
    await mount(data);
    expect(button('New work item').disabled).toBe(true);
    expect(button('Add item').getAttribute('aria-disabled')).toBe('true');
    const drawer = await openDrawer();
    expect(
      drawer.querySelector<HTMLInputElement>('input[aria-label="Sub-item title"]')?.disabled,
    ).toBe(true);
    expect(button('Add sub-item', drawer).disabled).toBe(true);
  },
);

async function openDrawer() {
  await click(button('Write outline'));
  const drawer = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!drawer) throw new Error('Work item drawer did not open');
  return drawer;
}

function checkPost(action: string, payload: unknown) {
  const writes = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(writes).toHaveLength(1);
  const [path, init] = writes[0]!;
  expect(path).toBe(`${workPath}/draft/${action}`);
  expect(jsonBody(init)).toEqual(payload);
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  history.replaceState(null, '', `/projects/${projectId}/board`);
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('loads priority groups and keeps saved target-date order when switching to Kanban', async () => {
  const data = board();
  data.workItems[1] = { ...data.workItems[1]!, priority: 'high', targetDate: '2026-12-15' };
  data.workItems[2] = { ...data.workItems[2]!, priority: 'low', targetDate: '2026-12-01' };
  data.views.push({
    id: 'deadlines',
    projectId,
    name: 'Upcoming deadlines',
    ownerUserId: 'owner',
    shared: false,
    version: 1,
    filters: {},
    displayFilters: {
      layout: 'list',
      groupBy: 'priority',
      orderBy: 'target_date',
      showSubItems: true,
    },
  });
  await mount(data);
  await click(document.querySelector('button[aria-label="Filter"]'));
  await click(button('Saved views'));
  const view = [...document.querySelectorAll('[role="option"]')].find(
    (option) => option.textContent?.trim() === 'Upcoming deadlines',
  );
  await click(view ?? null);
  for (const [heading, name] of [
    ['High', 'Check draft'],
    ['Low', 'Publish notes'],
  ] as const) {
    const group = button(new RegExp('^' + heading + '\\s*1$')).closest('section')!;
    expect(button(name, group)).toBeTruthy();
  }
  await click(document.querySelector('button[aria-label="View"]'));
  await click(
    [...document.querySelectorAll('[role="menuitemradio"]')].find(
      (entry) => entry.textContent?.trim() === 'Kanban',
    ) ?? null,
  );
  const titles = document.querySelectorAll('section[aria-label="Review"] article > button');
  expect(Array.from(titles, (title) => title.textContent)).toEqual([
    'Publish notes',
    'Check draft',
  ]);

  const source = adapter.sources.get(button('Write outline').closest('article')!)!();
  const dropOnColumn = async (name: string) => {
    const column = document.querySelector<HTMLElement>(`section[aria-label="${name}"]`)!;
    const target = adapter.targets.get(column)!({ input: { clientX: 0, clientY: 0 } });
    await act(() => {
      for (const drop of adapter.monitors)
        drop({
          source: { data: source },
          location: { current: { dropTargets: [{ data: target }] } },
        });
      return Promise.resolve();
    });
  };
  await dropOnColumn('To do');
  expect(fetchMock).not.toHaveBeenCalled();
  // Not ordered by sort order, so the card goes to the end: one step past Publish notes (220).
  fetchMock.mockResolvedValueOnce(
    Response.json({ ...data.workItems[0], stateId: reviewId, sortOrder: 65755, version: 8 }),
  );
  await dropOnColumn('Review');
  expect(fetchMock.mock.calls[0]?.[0]).toBe(workPath + '/draft/move');
  expect(button('Write outline').closest('section')?.getAttribute('aria-label')).toBe('Review');
});

it('gives a project team member drag handles and the column move, but nobody off the team', async () => {
  const member = board(false);
  member.workItems = member.workItems.map((entry) => ({ ...entry, assigneeUserIds: ['staff'] }));
  expect(member.capabilities.canWriteWorkItems).toBe(false);
  await mount(member);
  const card = button('Write outline').closest('article')!;
  expect(card.getAttribute('data-draggable')).toBe('true');
  expect(adapter.sources.has(card)).toBe(true);
  expect(button(/new work item/i).disabled).toBe(true);

  expect(card.querySelector('[aria-label="Move column for Write outline"]')).not.toBeNull();

  fetchMock.mockResolvedValueOnce(
    Response.json({ ...member.workItems[0], stateId: reviewId, version: 8 }),
  );
  const column = document.querySelector<HTMLElement>('section[aria-label="Review"]')!;
  const source = adapter.sources.get(card)!();
  const target = adapter.targets.get(column)!({ input: { clientX: 0, clientY: 0 } });
  await act(() => {
    for (const drop of adapter.monitors)
      drop({
        source: { data: source },
        location: { current: { dropTargets: [{ data: target }] } },
      });
    return Promise.resolve();
  });
  const [path, init] = fetchMock.mock.calls.find(([, call]) => call?.method === 'POST')!;
  expect(path).toBe(workPath + '/draft/move');
  expect(jsonBody(init)).toMatchObject({ expectedVersion: 7, stateId: reviewId });
  await mounted?.unmount();
  mounted = undefined;
  fetchMock.mockReset();

  const outsider = board(false);
  outsider.capabilities.canMoveWorkItems = false;
  await mount(outsider);
  expect(document.querySelector('article[data-draggable="true"]')).toBeNull();
  expect(adapter.sources.size).toBe(0);
  expect(document.querySelector('[aria-label^="Move column"]')).toBeNull();
});

it('renders the final calendar day at every timeline zoom', async () => {
  const data = board();
  mounted = await mountForm(
    <PmGanttView
      projectCode={data.project.code}
      states={data.states}
      items={[{ ...data.workItems[0]!, targetDate: '9999-12-31' }]}
      milestones={[]}
      team={data.team}
      capabilities={data.capabilities}
      initialAnchorDate="9996-01-01"
      onSelectItem={vi.fn()}
      onUpdateItemDates={vi.fn()}
    />,
  );
  const pane = document.querySelector<HTMLElement>('[aria-label="Timeline dates"]')!;
  for (const [zoom, lastTick] of [
    ['Week', 'Dec 31'],
    ['Month', 'Dec 26'],
    ['Quarter', 'Dec 9999'],
  ] as const) {
    await click(button(zoom));
    const width = parseFloat((pane.firstElementChild as HTMLElement).style.width);
    act(() => {
      pane.scrollLeft = width - 1;
      pane.dispatchEvent(new Event('scroll'));
    });
    expect(pane.textContent).toContain(lastTick);
    expect(button(/Write outline/).textContent).toContain('Due 9999-12-31');
  }
});

it('switches among five layouts and renders the work item in each', async () => {
  await mount();
  const layouts = [
    ['List', 'section:has(h3 button[aria-expanded])'],
    ['Spreadsheet', 'table'],
    ['Calendar', '[aria-label="Unscheduled"]'],
    ['Gantt', 'section[aria-label="Timeline"]'],
    ['Kanban', '[aria-label="Kanban board"]'],
  ] as const;
  for (const [label, selector] of layouts) {
    await click(document.querySelector('button[aria-label="View"]'));
    const control = [...document.querySelectorAll('[role="menuitemradio"]')].find(
      (entry) => entry.textContent?.trim() === label,
    );
    expect(document.querySelectorAll('[role="menuitemradio"][aria-checked="true"]')).toHaveLength(
      1,
    );
    await click(control ?? null);
    expect(document.querySelector('[role="menu"]')).toBeNull();
    await click(document.querySelector('button[aria-label="View"]'));
    expect(
      [...document.querySelectorAll('[role="menuitemradio"][aria-checked="true"]')].map((entry) =>
        entry.textContent?.trim(),
      ),
    ).toEqual([label]);
    await act(() =>
      Promise.resolve(
        document.activeElement?.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        ),
      ),
    );

    expect(document.querySelector(selector)?.textContent).toContain('Write outline');
  }
});

async function dropOutlineBeforePublish() {
  await dropOutlineOnPublish('top');
}

async function dropOutlineOnReviewColumn() {
  const source = adapter.sources.get(button('Write outline').closest('article')!)!();
  const column = document.querySelector<HTMLElement>('section[aria-label="Review"]')!;
  const target = adapter.targets.get(column)!({ input: { clientX: 0, clientY: 0 } });
  await act(() => {
    for (const drop of [...adapter.monitors])
      drop({
        source: { data: source },
        location: { current: { dropTargets: [{ data: target }] } },
      });
    return Promise.resolve();
  });
}

async function dropOutlineOnPublish(edge: 'top' | 'bottom') {
  const sourceCard = button('Write outline').closest('article')!;
  const targetCard = button('Publish notes').closest('article')!;
  vi.spyOn(targetCard, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 100, 80));
  const source = adapter.sources.get(sourceCard)!();
  const clientY = edge === 'top' ? 101 : 179;
  const target = adapter.targets.get(targetCard)!({ input: { clientX: 50, clientY } });
  await act(() => {
    for (const drop of [...adapter.monitors])
      drop({
        source: { data: source },
        location: { current: { dropTargets: [{ data: target }] } },
      });
    return Promise.resolve();
  });
}

it('posts the midpoint and current version when a card drops between two items in another column', async () => {
  const data = board();
  await mount(data);
  fetchMock.mockResolvedValueOnce(
    Response.json({ ...data.workItems[0], stateId: reviewId, sortOrder: 150, version: 8 }),
  );
  await dropOutlineBeforePublish();
  checkPost('move', { expectedVersion: 7, stateId: reviewId, sortOrder: 150 });
  expect(document.querySelector('section[aria-label="Review"]')?.textContent).toContain(
    'Write outline',
  );
});

it.each([
  ['drops below the last card', () => dropOutlineOnPublish('bottom')],
  ['drops on the column below its cards', dropOutlineOnReviewColumn],
] as const)(
  'asks for the end of the column when a card %s, even past Number.MAX_SAFE_INTEGER',
  async (_, drop) => {
    const data = board();
    data.workItems[2]!.sortOrder = Number.MAX_SAFE_INTEGER;
    await mount(data);
    fetchMock.mockResolvedValueOnce(
      Response.json({ ...data.workItems[0], stateId: reviewId, sortOrder: 196605, version: 9 }),
    );
    fetchMock.mockResolvedValueOnce(
      Response.json(
        data.workItems.map((workItem, index) =>
          index === 0
            ? { ...workItem, stateId: reviewId, sortOrder: 196605, version: 9 }
            : index === 2
              ? { ...workItem, sortOrder: 131070 }
              : workItem,
        ),
      ),
    );
    await drop();
    checkPost('move', { expectedVersion: 7, stateId: reviewId, position: 'end' });
    expect(button('Write outline').closest('section')?.getAttribute('aria-label')).toBe('Review');
    const cards = document.querySelectorAll('section[aria-label="Review"] article');
    expect(cards[cards.length - 1]?.textContent).toContain('Write outline');
  },
);

it('explains the disabled assignee picker on keyboard focus for a non-manager and prevents assignment', async () => {
  await mount(board(false));
  const drawer = await openDrawer();
  const picker = drawer.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  expect(picker.disabled).toBe(true);
  const trigger = picker.closest<HTMLElement>('[tabindex="0"]')!;
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  await act(() => Promise.resolve(trigger.focus()));
  expect(document.activeElement).toBe(trigger);
  const tooltip = document.getElementById(trigger.getAttribute('aria-describedby') ?? '');
  expect(tooltip?.getAttribute('role')).toBe('tooltip');
  expect(tooltip?.textContent).toBe(PM_ONLY_ASSIGN_REASON);
  await click(picker);
  expect(picker.getAttribute('aria-expanded')).not.toBe('true');
  expect(fetchMock.mock.calls.some(([url]) => requestUrl(url).endsWith('/assign'))).toBe(false);
});

// The pm_work_item owner rule (pm-document-owner.policies.ts): a `pm.work_item.progress` grant at `all` uploads to
// any item; a narrower one only to an item the caller manages the project of or is assigned to.
it.each([
  ['an own holder on their assigned item', 'staff', ['staff'], 'own_items', true],
  ["an own holder on a teammate's item", 'staff', ['owner'], 'own_items', false],
  ["an all holder on a teammate's item", 'staff', ['owner'], 'every_item', true],
  ['the PM on an item assigned to someone else', 'owner', ['staff'], 'own_items', true],
] as const)(
  'decides the work-item upload per item for %s',
  async (_who, user, assignees, workItemUploads, enabled) => {
    const data = board(user === 'owner');
    data.workItems[0] = { ...data.workItems[0]!, assigneeUserIds: [...assignees] };
    data.capabilities = { ...data.capabilities, workItemUploads };
    await mount(data);
    const drawer = await openDrawer();
    const upload = button('Choose files or drop them here', drawer);
    expect(upload.getAttribute('aria-disabled')).toBe(String(!enabled));
  },
);

it('offers only the remaining project team and posts the new assignee list', async () => {
  const data = board();
  await mount(data);
  const drawer = await openDrawer();
  const picker = drawer.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  expect(picker.disabled).toBe(false);
  await click(picker);
  const options = [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];
  expect(options.map((entry) => entry.textContent?.trim())).toEqual(['Mira']);
  fetchMock.mockResolvedValueOnce(
    Response.json({ ...data.workItems[0], assigneeUserIds: ['owner', 'staff'], version: 8 }),
  );
  await click(options[0]!);
  checkPost('assign', { expectedVersion: 7, assigneeUserIds: ['owner', 'staff'] });
});

it.each([
  ['completed', true],
  ['cancelled', true],
  ['completed', false],
  ['cancelled', false],
] as const)('disables work item writes on a %s project (manager=%s)', async (status, manager) => {
  const data = board(manager, status);
  data.capabilities = pmCapabilities(
    new Map<Permission, AccessScope>([
      ['pm.work_item.read', 'all'],
      ['pm.work_item.write', 'all'],
      ['pm.work_item.progress', 'all'],
      ['pm.work_item.assign', 'all'],
    ]),
    {
      currentUserId: manager ? 'owner' : 'staff',
      isProjectManager: manager,
      onProject: manager,
      projectEditable: false,
    },
  );
  expect(data.capabilities.canWriteWorkItems).toBe(true);
  await mount(data);
  expect(document.body.textContent).toMatch(new RegExp(`${status}.*read.only`, 'i'));
  const create = button(/new work item/i);
  expect(create.disabled || create.getAttribute('aria-disabled') === 'true').toBe(true);
  await click(create);
  expect(button('Add item').getAttribute('aria-disabled')).toBe('true');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.querySelector('article[data-draggable="true"]')).toBeNull();
  const drawer = await openDrawer();
  expect(drawer.querySelector<HTMLInputElement>('input[role="combobox"]')?.disabled).toBe(true);
  expect(
    drawer.querySelector<HTMLInputElement>('input[aria-label="Sub-item title"]')?.disabled,
  ).toBe(true);
  expect(fetchMock.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(
    true,
  );
});

it('keeps filters and display properties in the compact toolbar and clears active chips', async () => {
  await mount();
  expect(document.querySelector('input[aria-label="Search work items"]')).toBeNull();
  expect(document.querySelector('[aria-label="Active filters"]')).toBeNull();
  await click(document.querySelector('button[aria-label="Filter"]'));
  const filters = document.querySelector('[role="dialog"][aria-label="Board filters"]')!;
  expect(button('Saved views', filters)).toBeTruthy();
  await click(button('Display properties', filters));
  const properties = document.querySelector('[role="dialog"][aria-label="Display properties"]')!;
  expect(properties.textContent).toContain('Work item key');
  await click(properties.querySelector('[role="checkbox"]'));
  expect(document.querySelector('article')?.textContent).not.toContain('PRJ-1');
  await click(button('Back to filters', properties));
  await fill(document.querySelector('input[aria-label="Search work items"]'), 'write');
  await click(button('Priority', filters));
  await click(
    [...document.querySelectorAll('[role="option"]')].find(
      (entry) => entry.textContent?.trim() === 'High',
    ) ?? null,
  );
  // Native clicks give the option focus in a browser; jsdom's click helper does not.
  await act(() => {
    const option = document.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')!;
    option.focus();
    option.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    return Promise.resolve();
  });
  await act(() => {
    (filters as HTMLElement).focus();
    filters.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    return Promise.resolve();
  });
  expect(document.querySelector('[aria-label="Board filters"]')).toBeNull();
  const chips = document.querySelector('[aria-label="Active filters"]')!;
  expect(chips.textContent).toContain('Search: write');
  expect(chips.textContent).toContain('Priority: High');
  expect(button('Clear all', chips)).toBeTruthy();
  await click(chips.querySelector('button[aria-label="Remove Priority filter"]'));
  expect(
    parsePmFilterSearchParams(new URLSearchParams(location.search)).filters.priority,
  ).toBeUndefined();
  expect(chips.textContent).not.toContain('Priority: High');
  expect(chips.textContent).not.toContain('Clear all');
  const removeSearch = chips.querySelector<HTMLButtonElement>(
    'button[aria-label="Remove Search filter"]',
  )!;
  await act(() => Promise.resolve(removeSearch.focus()));
  await click(removeSearch);
  expect(document.querySelector('[aria-label="Active filters"]')).toBeNull();
  expect(new URLSearchParams(location.search).get('q')).toBeNull();
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Filter');
});

it('saves and deletes an owned saved view from the filter menu', async () => {
  await mount();
  const filter = () => document.querySelector('button[aria-label="Filter"]');
  await click(filter());
  await click(button('Save view'));
  const dialog = () => document.querySelector('[role="dialog"]')!;
  const saved = {
    id: 'owned',
    projectId,
    name: 'My board',
    ownerUserId: 'owner',
    shared: false,
    version: 1,
    filters: {},
    displayFilters: {
      layout: 'kanban',
      groupBy: 'state',
      orderBy: 'sort_order',
      showSubItems: true,
    },
  };
  fetchMock.mockResolvedValueOnce(Response.json(saved));
  await fill(dialog().querySelector('input:not([type="checkbox"])'), saved.name);
  await click(button('Save view', dialog()));
  expect(fetchMock.mock.calls[0]?.[0]).toBe(`/api/pm/projects/${projectId}/views`);
  expect(jsonBody(fetchMock.mock.calls[0]?.[1])).toMatchObject({ name: saved.name, shared: false });
  await click(filter());
  expect(button('My board')).toBeTruthy();
  await click(button('Delete view'));
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
  await click(button('Delete view', dialog()));
  expect(fetchMock.mock.calls[1]?.[0]).toBe(`/api/pm/projects/${projectId}/views/owned`);
  expect(fetchMock.mock.calls[1]?.[1]?.method).toBe('DELETE');
  await click(filter());
  expect(button('Saved views')).toBeTruthy();
  expect(
    [...document.querySelectorAll('button')].some((entry) => entry.textContent === 'Delete view'),
  ).toBe(false);
});

it('shows all URL-backed filters as removable chips and clears them without changing layout', async () => {
  const filters = serializePmFilters({
    ...parsePmFilterSearchParams(new URLSearchParams()),
    filters: { state_group: ['started'], start_date: ['2026-12-01', '2026-12-31'] },
  })!;
  const params = new URLSearchParams({ filters, layout: 'list', q: 'write' });
  await mount(board(), params.toString());
  const chips = document.querySelector('[aria-label="Active filters"]')!;
  expect(chips.textContent).toContain('State group: Started');
  expect(chips.textContent).toContain('Start date: 2026-12-01 – 2026-12-31');
  await click(button('Clear all', chips));
  expect(document.querySelector('[aria-label="Active filters"]')).toBeNull();
  const state = parsePmFilterSearchParams(new URLSearchParams(location.search));
  expect(state.filters).toEqual({});
  expect(state.query).toBe('');
  expect(state.layout).toBe('list');
});

it('merges cycle and milestone shorthand into the serialized API filters', () => {
  const existingCycle = '10000000-0000-4000-8000-000000000001';
  const cycle = '10000000-0000-4000-8000-000000000002';
  const milestone = '20000000-0000-4000-8000-000000000001';
  const params = new URLSearchParams(
    `?cycle=${existingCycle}&cycle=+${cycle}+&cycle=&milestone=${milestone}&milestone=${milestone}`,
  );
  params.set('filters', JSON.stringify({ cycle_id__in: existingCycle }));

  const state = parsePmFilterSearchParams(params);
  expect(state.filters).toEqual({ cycle: [existingCycle, cycle], milestone: [milestone] });
  expect(JSON.parse(serializePmFilters(state)!)).toEqual({
    and: [{ cycle_id__in: `${existingCycle},${cycle}` }, { module_id__in: milestone }],
  });
});

it('writes a selected filter to the URL immediately and fetches the same filter without Apply', async () => {
  await mount();
  await click(document.querySelector('button[aria-label="Filter"]'));
  const filters = document.querySelector('[role="dialog"][aria-label="Board filters"]')!;
  expect(
    [...filters.querySelectorAll('button')].some((entry) => entry.textContent?.trim() === 'Apply'),
  ).toBe(false);
  await click(button('Priority', filters));
  const high = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (entry) => entry.textContent?.trim() === 'High',
  );
  await click(high ?? null);
  const params = new URLSearchParams(location.search);
  expect(parsePmFilterSearchParams(params).filters.priority).toEqual(['high']);
  await act(async () => {
    await vi.waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([url]) =>
            new URL(requestUrl(url), location.origin).searchParams.get('filters') ===
            params.get('filters'),
        ),
      ).toBe(true),
    );
  });
});

it.each([
  ['a rebalanced version', 9, 80, 220, 150],
  ['a colliding order', 8, 1, 1 + Number.EPSILON, 1],
  // Another user's card already sat at 150: the server put this one in the gap above it.
  ['an order the server moved past an unseen tie', 8, 80, 220, 115],
] as const)(
  'refreshes sibling items after a move with %s',
  async (_, version, first, last, stored) => {
    const data = board();
    data.workItems[1]!.sortOrder = first;
    data.workItems[2]!.sortOrder = last;
    await mount(data);
    fetchMock.mockResolvedValueOnce(
      Response.json({ ...data.workItems[0], stateId: reviewId, sortOrder: stored, version }),
    );
    await dropOutlineBeforePublish();
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method ?? 'GET'])).toEqual([
      [workPath + '/draft/move', 'POST'],
      [workPath, 'GET'],
    ]);
  },
);

it('replaces a conflicting move with the latest work items', async () => {
  const data = board();
  await mount(data);
  fetchMock.mockResolvedValueOnce(
    Response.json({ error: { message: 'Version conflict' } }, { status: 409 }),
  );
  fetchMock.mockResolvedValueOnce(
    Response.json([{ ...data.workItems[0], name: 'Revised outline', version: 8 }]),
  );
  await dropOutlineBeforePublish();
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([workPath + '/draft/move', workPath]);
  expect(document.querySelector('section[aria-label="To do"]')?.textContent).toContain(
    'Revised outline',
  );
  expect(document.querySelector('section[aria-label="Review"]')?.textContent).not.toContain(
    'Write outline',
  );
});

it('shows fuzzy matches immediately as the user types', async () => {
  await mount();
  await click(document.querySelector('button[aria-label="Filter"]'));
  await fill(document.querySelector('input[aria-label="Search work items"]'), 'wrt');
  expect(new URLSearchParams(location.search).get('q')).toBe('wrt');
  expect(
    [...document.querySelectorAll('article button')].map((entry) => entry.textContent),
  ).toContain('Write outline');
  expect(document.querySelector('[aria-label="Kanban board"]')?.textContent).not.toContain(
    'Publish notes',
  );
  expect(fetchMock).not.toHaveBeenCalled();
});

it('requires a title and creates the item in the project default state', async () => {
  const data = board();
  data.states.reverse();
  await mount(data);
  await click(button(/new work item/i));
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const title = dialog.querySelector<HTMLInputElement>('input[name="name"]')!;
  const submit = button('Create work item', dialog);
  await click(submit);
  expect(title.validity.valueMissing).toBe(true);
  expect(fetchMock).not.toHaveBeenCalled();
  await fill(title, 'Schedule rollout');
  fetchMock.mockResolvedValueOnce(
    Response.json(item('created', 'Schedule rollout', 4, 60, todoId)),
  );
  await click(submit);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0]!;
  expect(url).toBe(workPath);
  expect(init?.method).toBe('POST');
  expect(jsonBody(init)).toMatchObject({
    name: 'Schedule rollout',
    stateId: todoId,
    priority: 'none',
  });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(
    button('Schedule rollout', document.querySelector('section[aria-label="To do"]')!),
  ).toBeTruthy();
});

it('requires confirmation to delete your comment and leaves another author’s comment in place', async () => {
  await mount();
  const comments = [
    {
      id: 'mine',
      workItemId: 'draft',
      authorUserId: 'owner',
      commentHtml: '<p>Review on Tuesday</p>',
      createdAt: timestamp,
      updatedAt: timestamp,
    },
    {
      id: 'theirs',
      workItemId: 'draft',
      authorUserId: 'staff',
      commentHtml: '<p>Check the dates</p>',
      createdAt: timestamp,
      updatedAt: timestamp,
    },
  ];
  fetchMock.mockImplementation((input, init) => {
    const url = requestUrl(input);
    if (init?.method === 'DELETE' && url === workPath + '/draft/comments/mine')
      return Promise.resolve(new Response(null, { status: 204 }));
    if (url === workPath + '/draft/comments') return Promise.resolve(Response.json(comments));
    if (url.includes('/work-items/') && (url.endsWith('/documents') || url.endsWith('/relations')))
      return Promise.resolve(Response.json([]));
    return Promise.reject(new Error('Unexpected request: ' + url));
  });
  const drawer = await openDrawer();
  const rows = [...drawer.querySelectorAll('article')];
  expect(rows).toHaveLength(2);
  const mine = rows.find((row) => row.textContent?.includes('Review on Tuesday'))!;
  const theirs = rows.find((row) => row.textContent?.includes('Check the dates'))!;
  expect(mine.textContent).toContain('Rina');
  expect(theirs.textContent).toContain('Mira');
  expect(theirs.querySelector('button')).toBeNull();
  await click(button('Delete comment', mine));
  const confirm = [
    ...document.querySelectorAll<HTMLElement>('[role="dialog"],[role="alertdialog"]'),
  ].find((dialog) => dialog !== drawer)!;
  expect(confirm.textContent).toContain('Delete comment?');
  expect(
    fetchMock.mock.calls.filter(([url]) => requestUrl(url) === workPath + '/draft/comments'),
  ).toHaveLength(1);
  await click(button('Delete comment', confirm));
  const deleteCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'DELETE')!;
  expect(deleteCall[0]).toBe(workPath + '/draft/comments/mine');
  expect(drawer.textContent).not.toContain('Review on Tuesday');
  expect(drawer.textContent).toContain('Check the dates');
});

it.each([
  { manager: true, assigned: false, progress: true, editable: true },
  { manager: false, assigned: true, progress: false, editable: false },
])(
  'gates drawer progress for manager=$manager, assigned=$assigned, grant=$progress',
  async ({ manager, assigned, progress, editable }) => {
    const data = board(manager);
    data.capabilities.canWriteWorkItems = false;
    data.capabilities.canProgressWorkItems = progress;
    data.workItems[0]!.assigneeUserIds = assigned ? [data.capabilities.currentUserId] : [];
    await mount(data);
    const drawer = await openDrawer();
    expect(button('To do', drawer).disabled).toBe(!editable);
    expect(
      Boolean(drawer.querySelector('[contenteditable="true"][aria-label="Description"]')),
    ).toBe(editable);
    expect(drawer.textContent?.includes('Add comment')).toBe(editable);
  },
);

function controlByLabel(labelText: string, root: ParentNode): HTMLElement {
  const label = [...root.querySelectorAll('label')].find(
    (element) => element.textContent?.trim() === labelText,
  );
  const id = label?.getAttribute('for');
  const control = id ? document.getElementById(id) : null;
  if (!control) throw new Error('Missing control labelled ' + labelText);
  return control;
}

async function pickOption(root: ParentNode, labelText: string, optionText: string) {
  await click(controlByLabel(labelText, root));
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (element) => element.textContent?.trim() === optionText,
  );
  await click(option ?? null);
}

function blur(element: Element) {
  return act(() =>
    Promise.resolve(element.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))),
  );
}

it('hydrates attachments and relations with loading, error and retry', async () => {
  const data = board();
  await mount(data);
  const itemPath = `${workPath}/draft`;
  let resolveDocuments!: (response: Response) => void;
  let rejectRelations!: (error: Error) => void;
  fetchMock.mockImplementation((input) => {
    const url = requestUrl(input);
    if (url.endsWith('/comments')) return Promise.resolve(Response.json([]));
    if (url === itemPath + '/documents')
      return new Promise<Response>((resolve) => {
        resolveDocuments = resolve;
      });
    if (url === itemPath + '/relations')
      return new Promise<Response>((_, reject) => {
        rejectRelations = reject;
      });
    return Promise.reject(new Error('Unexpected request: ' + url));
  });
  const drawer = await openDrawer();
  expect(drawer.textContent).toContain('Loading attachments…');
  expect(drawer.textContent).toContain('Loading relations…');
  const file = {
    documentId: '00000000-0000-4000-8000-000000000011',
    versionId: '00000000-0000-4000-8000-000000000012',
    filename: 'Spec.pdf',
    sizeBytes: 12,
    declaredMime: 'application/pdf',
    mimeType: 'application/pdf',
    status: 'clean' as const,
    scannedAt: timestamp,
  };
  await act(async () => {
    resolveDocuments(Response.json([file]));
    await Promise.resolve();
  });
  expect(drawer.textContent).not.toContain('Loading attachments…');
  expect(drawer.textContent).toContain('Spec.pdf');
  await act(async () => {
    rejectRelations(new Error('Relations unavailable'));
    await Promise.resolve();
  });
  expect(drawer.textContent).toContain('Relations unavailable');
  const relation = {
    id: 'rel-1',
    workItemId: 'draft',
    relatedWorkItemId: 'first',
    relationType: 'blocked_by' as const,
    createdBy: 'owner',
    createdAt: timestamp,
  };
  fetchMock.mockImplementation((input) => {
    const url = requestUrl(input);
    if (url.endsWith('/comments')) return Promise.resolve(Response.json([]));
    if (url === itemPath + '/documents') return Promise.resolve(Response.json([file]));
    if (url === itemPath + '/relations') return Promise.resolve(Response.json([relation]));
    return Promise.reject(new Error('Unexpected request: ' + url));
  });
  const relationsSection = [...drawer.querySelectorAll('section')].find(
    (section) => section.querySelector('h3')?.textContent === 'Relations',
  )!;
  await click(button('Retry', relationsSection));
  await vi.waitFor(() =>
    expect(relationsSection.textContent).toContain('blocked by · Check draft'),
  );
});

it('auto-saves discrete controls and serializes queued saves with the latest version', async () => {
  const data = board();
  const original = data.workItems[0]!;
  await mount(data);
  const pending: ((response: Response) => void)[] = [];
  const bodies: unknown[] = [];
  fetchMock.mockImplementation((input, init) => {
    const url = requestUrl(input);
    if (init?.method === 'PATCH' && url === `${workPath}/draft`) {
      bodies.push(jsonBody(init));
      return new Promise<Response>((resolve) => pending.push(resolve));
    }
    if (url.endsWith('/comments') || url.endsWith('/documents') || url.endsWith('/relations'))
      return Promise.resolve(Response.json([]));
    return Promise.reject(new Error('Unexpected request: ' + url));
  });
  const drawer = await openDrawer();
  await pickOption(drawer, 'Priority', 'High');
  expect(pending).toHaveLength(1);
  expect(bodies).toEqual([{ expectedVersion: original.version, priority: 'high' }]);
  await pickOption(drawer, 'State', 'Review');
  expect(pending).toHaveLength(1);
  await act(async () => {
    pending.shift()!(
      Response.json({ ...original, priority: 'high', version: original.version + 1 }),
    );
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(pending).toHaveLength(1));
  expect(bodies).toEqual([
    { expectedVersion: original.version, priority: 'high' },
    { expectedVersion: original.version + 1, stateId: reviewId },
  ]);
  await act(async () => {
    pending.shift()!(
      Response.json({
        ...original,
        priority: 'high',
        stateId: reviewId,
        version: original.version + 2,
      }),
    );
    await Promise.resolve();
  });
  expect(drawer.textContent).toContain('Saved');
});

it('auto-saves text on blur and after the debounce, skipping an empty name', async () => {
  const data = board();
  const original = data.workItems[0]!;
  await mount(data);
  const drawer = await openDrawer();
  let version = original.version;
  const bodies: unknown[] = [];
  fetchMock.mockImplementation((input, init) => {
    const url = requestUrl(input);
    if (init?.method === 'PATCH' && url === `${workPath}/draft`) {
      const body = jsonBody(init) as Record<string, unknown> & { expectedVersion: number };
      bodies.push(body);
      const { expectedVersion: _expected, ...patch } = body;
      version += 1;
      return Promise.resolve(Response.json({ ...original, ...patch, version }));
    }
    if (url.endsWith('/comments') || url.endsWith('/documents') || url.endsWith('/relations'))
      return Promise.resolve(Response.json([]));
    return Promise.reject(new Error('Unexpected request: ' + url));
  });
  const title = drawer.querySelector<HTMLInputElement>('[aria-label="Work item title"]')!;
  await fill(title, '');
  await blur(title);
  expect(bodies).toHaveLength(0);
  await fill(title, 'Renamed item');
  expect(bodies).toHaveLength(0);
  await blur(title);
  expect(bodies).toEqual([{ expectedVersion: original.version, name: 'Renamed item' }]);
  await fill(title, 'Debounced item');
  expect(bodies).toHaveLength(1);
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 650)));
  expect(bodies).toEqual([
    { expectedVersion: original.version, name: 'Renamed item' },
    { expectedVersion: original.version + 1, name: 'Debounced item' },
  ]);
  const estimate = controlByLabel('Estimate hours', drawer);
  await fill(estimate, '12.5');
  await blur(estimate);
  expect(bodies[2]).toEqual({ expectedVersion: original.version + 2, estimateHours: '12.5' });
});

it('stops queued autosaves on a conflict and discards edits against the latest item', async () => {
  const data = board();
  const original = data.workItems[0]!;
  const latest = { ...original, name: 'Latest title', version: original.version + 1 };
  await mount(data);
  const pending: ((response: Response) => void)[] = [];
  const bodies: unknown[] = [];
  fetchMock.mockImplementation((input, init) => {
    const url = requestUrl(input);
    if (init?.method === 'PATCH' && url === `${workPath}/draft`) {
      bodies.push(jsonBody(init));
      return new Promise<Response>((resolve) => pending.push(resolve));
    }
    if (url === workPath && (!init?.method || init.method === 'GET'))
      return Promise.resolve(Response.json([latest]));
    if (url.endsWith('/comments') || url.endsWith('/documents') || url.endsWith('/relations'))
      return Promise.resolve(Response.json([]));
    return Promise.reject(new Error('Unexpected request: ' + url));
  });
  const drawer = await openDrawer();
  const title = drawer.querySelector<HTMLInputElement>('[aria-label="Work item title"]')!;
  await fill(title, 'Unsaved title');
  await blur(title);
  expect(bodies).toEqual([{ expectedVersion: original.version, name: 'Unsaved title' }]);
  await pickOption(drawer, 'Priority', 'High');
  expect(bodies).toHaveLength(1);
  await act(async () => {
    pending.shift()!(Response.json({ error: { message: 'Version conflict' } }, { status: 409 }));
    await Promise.resolve();
  });
  await vi.waitFor(() =>
    expect(drawer.querySelector('[role="alert"]')?.textContent).toContain(
      'This work item was updated elsewhere. Review the latest values, or discard your unsaved edits.',
    ),
  );
  expect(bodies).toHaveLength(1);
  expect(title.value).toBe('Unsaved title');
  await click(button('Discard unsaved edits', drawer));
  expect(title.value).toBe('Latest title');
  expect(drawer.querySelector('[role="alert"]')).toBeNull();
});

it('retries kept edits against the latest version after a conflict', async () => {
  const data = board();
  const original = data.workItems[0]!;
  const latest = { ...original, name: 'Latest title', version: original.version + 1 };
  await mount(data);
  const pending: ((response: Response) => void)[] = [];
  const bodies: unknown[] = [];
  fetchMock.mockImplementation((input, init) => {
    const url = requestUrl(input);
    if (init?.method === 'PATCH' && url === `${workPath}/draft`) {
      bodies.push(jsonBody(init));
      return new Promise<Response>((resolve) => pending.push(resolve));
    }
    if (url === workPath && (!init?.method || init.method === 'GET'))
      return Promise.resolve(Response.json([latest]));
    if (url.endsWith('/comments') || url.endsWith('/documents') || url.endsWith('/relations'))
      return Promise.resolve(Response.json([]));
    return Promise.reject(new Error('Unexpected request: ' + url));
  });
  const drawer = await openDrawer();
  const title = drawer.querySelector<HTMLInputElement>('[aria-label="Work item title"]')!;
  await fill(title, 'Unsaved title');
  await blur(title);
  await act(async () => {
    pending.shift()!(Response.json({ error: { message: 'Version conflict' } }, { status: 409 }));
    await Promise.resolve();
  });
  await vi.waitFor(() =>
    expect(drawer.querySelector('[role="alert"]')?.textContent).toContain(
      'This work item was updated elsewhere.',
    ),
  );
  await click(button('Keep edits against latest version', drawer));
  await vi.waitFor(() => expect(bodies).toHaveLength(2));
  expect(bodies[1]).toEqual({ expectedVersion: latest.version, name: 'Unsaved title' });
  await act(async () => {
    pending.shift()!(
      Response.json({ ...latest, name: 'Unsaved title', version: latest.version + 1 }),
    );
    await Promise.resolve();
  });
  expect(title.value).toBe('Unsaved title');
  expect(drawer.textContent).toContain('Saved');
});

it('auto-saves the description and retries kept edits against the latest version', async () => {
  const data = board();
  const original = data.workItems[0]!;
  const latest = {
    ...original,
    descriptionHtml: '<p>Server revision</p>',
    version: original.version + 1,
  };
  await mount(data);
  const drawer = await openDrawer();
  const editor = drawer.querySelector<HTMLElement>(
    '[contenteditable="true"][aria-label="Description"]',
  )!;
  const pending: ((response: Response) => void)[] = [];
  const bodies: unknown[] = [];
  fetchMock.mockImplementation((input, init) => {
    const url = requestUrl(input);
    if (init?.method === 'PATCH' && url === `${workPath}/draft`) {
      bodies.push(jsonBody(init));
      return new Promise<Response>((resolve) => pending.push(resolve));
    }
    if (url === workPath && (!init?.method || init.method === 'GET'))
      return Promise.resolve(Response.json([latest]));
    if (url.endsWith('/comments') || url.endsWith('/documents') || url.endsWith('/relations'))
      return Promise.resolve(Response.json([]));
    return Promise.reject(new Error('Unexpected request: ' + url));
  });
  await act(async () => {
    editor.querySelector('p')!.textContent = 'Description draft';
    await Promise.resolve();
  });
  await act(async () => {
    editor.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await Promise.resolve();
  });
  const descriptionHtml = '<p>Description draft</p>';
  await vi.waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toEqual({ expectedVersion: original.version, descriptionHtml });
  await act(async () => {
    pending.shift()!(Response.json({ error: { message: 'Version conflict' } }, { status: 409 }));
    await Promise.resolve();
  });
  await vi.waitFor(() =>
    expect(drawer.querySelector('[role="alert"]')?.textContent).toContain(
      'This work item was updated elsewhere.',
    ),
  );
  expect(editor.textContent).toBe('Description draft');
  await click(button('Keep edits against latest version', drawer));
  await vi.waitFor(() => expect(bodies).toHaveLength(2));
  expect(bodies[1]).toEqual({ expectedVersion: latest.version, descriptionHtml });
  await act(async () => {
    pending.shift()!(Response.json({ ...latest, descriptionHtml, version: latest.version + 1 }));
    await Promise.resolve();
  });
});

it('sends a revert PATCH when a field is changed back while the first PATCH is in flight', async () => {
  const data = board();
  const original = { ...data.workItems[0]!, priority: 'low' as const };
  data.workItems[0] = original;
  await mount(data);
  const pending: ((response: Response) => void)[] = [];
  const bodies: unknown[] = [];
  fetchMock.mockImplementation((input, init) => {
    const url = requestUrl(input);
    if (init?.method === 'PATCH' && url === `${workPath}/draft`) {
      bodies.push(jsonBody(init));
      return new Promise<Response>((resolve) => pending.push(resolve));
    }
    if (url.endsWith('/comments') || url.endsWith('/documents') || url.endsWith('/relations'))
      return Promise.resolve(Response.json([]));
    return Promise.reject(new Error('Unexpected request: ' + url));
  });
  const drawer = await openDrawer();
  await pickOption(drawer, 'Priority', 'High');
  await pickOption(drawer, 'Priority', 'Low');
  await act(async () => {
    pending.shift()!(
      Response.json({ ...original, priority: 'high', version: original.version + 1 }),
    );
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(bodies).toHaveLength(2));
  expect(bodies).toEqual([
    { expectedVersion: original.version, priority: 'high' },
    { expectedVersion: original.version + 1, priority: 'low' },
  ]);
  await act(async () => {
    pending.shift()!(
      Response.json({ ...original, priority: 'low', version: original.version + 2 }),
    );
    await Promise.resolve();
  });
  expect(drawer.textContent).toContain('Saved');
});

it('stops the autosave queue on a non-409 error so a later queued PATCH cannot mask it', async () => {
  const data = board();
  await mount(data);
  const pending: ((response: Response) => void)[] = [];
  const bodies: unknown[] = [];
  fetchMock.mockImplementation((input, init) => {
    const url = requestUrl(input);
    if (init?.method === 'PATCH' && url === `${workPath}/draft`) {
      bodies.push(jsonBody(init));
      return new Promise<Response>((resolve) => pending.push(resolve));
    }
    if (url.endsWith('/comments') || url.endsWith('/documents') || url.endsWith('/relations'))
      return Promise.resolve(Response.json([]));
    return Promise.reject(new Error('Unexpected request: ' + url));
  });
  const drawer = await openDrawer();
  await pickOption(drawer, 'Priority', 'High');
  await pickOption(drawer, 'State', 'Review');
  await act(async () => {
    pending.shift()!(Response.json({ error: { message: 'Server exploded' } }, { status: 500 }));
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(drawer.textContent).toContain('Server exploded'));
  expect(bodies).toHaveLength(1);
  expect(drawer.textContent).not.toContain('Saved');
});
