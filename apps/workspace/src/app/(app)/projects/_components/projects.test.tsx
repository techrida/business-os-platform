// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CLOSURE_CHECKLIST_ITEMS, type ProjectDto } from '@bos/contracts';
import { click, mountForm } from '@/test/form-interactions';
import { CreateProject } from './create-project';
import { Lifecycle, BASELINE_REQUIRED } from '../[id]/_components/lifecycle';
import { PlanEditor } from '../[id]/_components/plan-editor';
import ProjectLayout from '../[id]/layout';
import ProjectsPage from '../page';
import { getProject, listProjects } from '@/lib/api-projects';
import { ApiError } from '@/lib/api';
import { usePathname } from 'next/navigation';

const ID = '11111111-1111-4111-8111-111111111111';
const NOW = '2026-12-01T00:00:00Z';
const project: ProjectDto = {
  id: ID,
  code: 'PR-1',
  name: 'Delivery',
  status: 'draft',
  origin: 'manual',
  type: 'service',
  customerPartyId: ID,
  customerContactId: null,
  salesOrderId: null,
  quotationId: null,
  handoverId: null,
  projectManagerUserId: ID,
  departmentId: null,
  scope: '',
  plannedStart: null,
  plannedEnd: null,
  contractValue: '0.00',
  currency: 'NPR',
  contractValueNpr: '0.00',
  baselineBudgetApprovedAt: null,
  planVersion: 1,
  cancelledAt: null,
  cancelReason: null,
  team: [],
  closure: CLOSURE_CHECKLIST_ITEMS.map((item) => ({
    item,
    state: 'open',
    waiverApprovalRequestId: null,
    note: null,
    completedAt: null,
    completedByUserId: null,
  })),
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
};
vi.mock('@/lib/bff', () => ({
  requireStaffSession: vi.fn().mockResolvedValue({ roles: ['pmo'] }),
}));
vi.mock('@/lib/api-projects', () => ({
  getProject: vi.fn(() => Promise.resolve(project)),
  listProjects: vi.fn(),
}));
vi.mock('@/lib/api', () => ({
  ApiError: class extends Error {
    constructor(
      readonly status: number,
      message: string,
    ) {
      super(message);
    }
  },
}));
vi.mock('@/lib/api-kernel', () => ({
  failureOf: (error: { status: number }) => ({
    status: error.status,
    message: 'Unable to load projects',
  }),
}));
vi.mock('@/lib/grants', () => ({
  getGrants: () => Promise.resolve(new Map()),
  hasGrant: () => false,
}));
vi.mock('../_lib/directory', () => ({
  projectPeople: () => Promise.resolve([]),
  projectCustomers: () => Promise.resolve([]),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('Not found');
  },
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: vi.fn(() => `/projects/${ID}`),
  useSearchParams: () => new URLSearchParams(),
}));
let mounted: Awaited<ReturnType<typeof mountForm>>;
beforeEach(() => {
  vi.mocked(usePathname).mockReturnValue(`/projects/${ID}`);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});
afterEach(async () => {
  await mounted?.unmount();
  document.body.innerHTML = '';
});
const button = (label: string) =>
  [...mounted.container.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);

it.each([null, NOW])('gates activation when approval is %s', async (approved) => {
  mounted = await mountForm(
    <Lifecycle
      isAssignedPm
      project={{ ...project, status: 'planned', baselineBudgetApprovedAt: approved }}
      people={[]}
      permissions={{ write: true, activate: true, hold: true, reassign: false, close: false }}
    />,
  );
  const activate = button('Activate Project');
  expect(activate).toBeDefined();
  expect(activate?.getAttribute('aria-disabled')).toBe(approved ? null : 'true');
  if (!approved) {
    const description = activate?.getAttribute('aria-describedby');
    expect(description && document.getElementById(description)?.textContent).toContain(
      BASELINE_REQUIRED,
    );
  } else expect(activate?.disabled).toBe(false);
});
it('hides activation from staff who are not the assigned PM', async () => {
  mounted = await mountForm(
    <Lifecycle
      project={{ ...project, status: 'planned', baselineBudgetApprovedAt: NOW }}
      people={[]}
      isAssignedPm={false}
      permissions={{ write: true, activate: true, hold: true, reassign: false, close: false }}
    />,
  );
  expect(button('Activate Project')).toBeUndefined();
});
it.each(['founder', 'management', 'pmo', 'sales', 'project_manager'])(
  'gates manual creation for %s',
  async (role) => {
    mounted = await mountForm(<CreateProject roles={[role]} granted people={[]} customers={[]} />);
    const allowed = ['founder', 'management', 'pmo'].includes(role);
    expect(Boolean(button('Create Project'))).toBe(allowed);
    if (allowed) await click(button('Create Project') ?? null);
    expect(Boolean(document.querySelector('[role="dialog"]'))).toBe(allowed);
  },
);
it('hides creation without the live grant even for a founder', async () => {
  mounted = await mountForm(
    <CreateProject roles={['founder']} granted={false} people={[]} customers={[]} />,
  );
  expect(button('Create Project')).toBeUndefined();
});
it.each(['draft', 'planned', 'active'] as const)(
  'gates plan and team editing in %s',
  async (status) => {
    mounted = await mountForm(<PlanEditor project={{ ...project, status }} mayWrite people={[]} />);
    expect(Boolean(mounted.container.querySelector('input[name="name"]'))).toBe(
      status !== 'active',
    );
    expect(Boolean(button('Add Team Member'))).toBe(status !== 'active');
    expect(Boolean(button('Save Plan & Team'))).toBe(status !== 'active');
  },
);
it('shows all eight tabs with correct links', async () => {
  mounted = await mountForm(
    await ProjectLayout({ params: Promise.resolve({ id: ID }), children: <p>Overview content</p> }),
  );
  expect(mounted.container.textContent).toContain('Overview content');
  expect(mounted.container.textContent).toContain('Plan v1');
  const links = [...mounted.container.querySelectorAll('nav[aria-label="Project sections"] a')];
  expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
    ['Overview', `/projects/${ID}`],
    ['Board', `/projects/${ID}/board`],
    ['Milestones', `/projects/${ID}/milestones`],
    ['Cycles', `/projects/${ID}/cycles`],
    ['Budget', `/projects/${ID}/budget`],
    ['Change Requests', `/projects/${ID}/change-requests`],
    ['UAT', `/projects/${ID}/uat`],
    ['Closure', `/projects/${ID}/closure`],
  ]);
});

it('renders the page shell without project details or children when access is denied', async () => {
  vi.mocked(getProject).mockRejectedValueOnce(new ApiError(403, 'Forbidden'));
  mounted = await mountForm(
    await ProjectLayout({ params: Promise.resolve({ id: ID }), children: <p>Private content</p> }),
  );
  expect(mounted.container.querySelector('main [role="alert"]')?.textContent).toBe(
    'You do not have access to this project.',
  );
  expect(mounted.container.querySelector('nav, h1')).toBeNull();
  expect(mounted.container.textContent).not.toContain('Private content');
});

it('calls notFound for a missing project', async () => {
  vi.mocked(getProject).mockRejectedValueOnce(new ApiError(404, 'Missing'));
  await expect(
    ProjectLayout({ params: Promise.resolve({ id: ID }), children: null }),
  ).rejects.toThrow('Not found');
});

it.each([new ApiError(500, 'Server error'), new Error('Unexpected error')])(
  'rethrows other project loading errors: %s',
  async (error) => {
    vi.mocked(getProject).mockRejectedValueOnce(error);
    await expect(
      ProjectLayout({ params: Promise.resolve({ id: ID }), children: null }),
    ).rejects.toBe(error);
  },
);

it.each(['board', 'milestones', 'cycles', 'budget', 'change-requests', 'uat', 'closure'])(
  'selects the %s route in the shared project navigation',
  async (section) => {
    const href = `/projects/${ID}/${section}`;
    vi.mocked(usePathname).mockReturnValue(href);
    mounted = await mountForm(
      await ProjectLayout({
        params: Promise.resolve({ id: ID }),
        children: <p>Section content</p>,
      }),
    );
    expect(mounted.container.querySelectorAll('main')).toHaveLength(1);
    expect(mounted.container.querySelectorAll('h1')).toHaveLength(1);
    expect(
      mounted.container
        .querySelector('nav[aria-label="Project sections"] [aria-current="page"]')
        ?.getAttribute('href'),
    ).toBe(href);
  },
);

it('handles the unavailable project list without showing fake zero results', async () => {
  vi.mocked(listProjects).mockRejectedValueOnce({ status: 404 });
  mounted = await mountForm(await ProjectsPage({ searchParams: Promise.resolve({}) }));
  expect(mounted.container.querySelector('[role="alert"]')?.textContent).toContain(
    'Projects cannot be listed here yet. Open a project from its handover.',
  );
  expect(mounted.container.querySelector('table')).toBeNull();
  expect(mounted.container.textContent).not.toContain('No projects found');
});
it('keeps the project manager on the roster', async () => {
  mounted = await mountForm(
    <PlanEditor
      project={{
        ...project,
        team: [{ userId: ID, projectRole: 'Manager', joinedOn: '2026-12-01' }],
      }}
      mayWrite
      people={[{ id: ID, name: 'Asha', role: 'PMO' }]}
    />,
  );
  const remove = mounted.container.querySelector('button[aria-label="Remove Asha"]');
  expect(remove?.getAttribute('aria-disabled')).toBe('true');
  await click(remove);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
