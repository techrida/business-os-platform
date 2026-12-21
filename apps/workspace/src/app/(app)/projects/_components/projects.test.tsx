// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CLOSURE_CHECKLIST_ITEMS, type ProjectDto } from '@bos/contracts';
import { choose, click, fill, mountForm, submit } from '@/test/form-interactions';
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
  businessCategory: null,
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
  hasGrant: () => true,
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
  vi.unstubAllGlobals();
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
    mounted = await mountForm(
      <CreateProject roles={[role]} granted canCreateCustomer={false} people={[]} customers={[]} />,
    );
    const allowed = ['founder', 'management', 'pmo'].includes(role);
    expect(Boolean(button('Create Project'))).toBe(allowed);
    if (allowed) await click(button('Create Project') ?? null);
    expect(Boolean(document.querySelector('[role="dialog"]'))).toBe(allowed);
  },
);
it('hides creation without the live grant even for a founder', async () => {
  mounted = await mountForm(
    <CreateProject
      roles={['founder']}
      granted={false}
      canCreateCustomer={false}
      people={[]}
      customers={[]}
    />,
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
it('edits type and business category while the plan is open', async () => {
  mounted = await mountForm(
    <PlanEditor project={{ ...project, status: 'draft' }} mayWrite people={[]} />,
  );
  const labels = [...mounted.container.querySelectorAll('label')].map((item) =>
    item.textContent?.trim(),
  );
  expect(labels).toContain('Type');
  expect(labels).toContain('Business category');
  expect(field('type')).toBeTruthy();
  expect(field('businessCategory')).toBeTruthy();

  await mounted.unmount();
  mounted = await mountForm(
    <PlanEditor project={{ ...project, status: 'active' }} mayWrite people={[]} />,
  );
  expect(mounted.container.textContent).toContain('Service');
  expect(mounted.container.textContent).toContain('Not set');
  expect(field('type')).toBeNull();
  expect(field('businessCategory')).toBeNull();
});
it('shows all nine tabs with correct links when all project grants are present', async () => {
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
    ['Billing rates', `/projects/${ID}/billing-rates`],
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

it.each([
  'board',
  'milestones',
  'cycles',
  'budget',
  'change-requests',
  'uat',
  'closure',
  'billing-rates',
])('selects the %s route in the shared project navigation', async (section) => {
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
});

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

const CUSTOMER_ID = '22222222-2222-4222-8222-222222222222';
const NEW_CUSTOMER_ID = '33333333-3333-4333-8333-333333333333';
const manager = { id: ID, name: 'Morgan' };
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]:last-of-type')!;
const field = (name: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"]`);
const combo = (name: string) =>
  [...document.querySelectorAll<HTMLInputElement>('[role="combobox"]')].find(
    (input) =>
      document.getElementById(input.getAttribute('aria-labelledby') ?? '')?.textContent === name,
  ) ?? null;
const option = (name: string) =>
  [...document.querySelectorAll('[role="option"]')].find((item) =>
    item.textContent?.includes(name),
  ) ?? null;

async function openCreate(canCreateCustomer: boolean) {
  mounted = await mountForm(
    <CreateProject
      roles={['pmo']}
      granted
      canCreateCustomer={canCreateCustomer}
      people={[manager]}
      customers={[{ value: CUSTOMER_ID, label: 'Existing customer' }]}
    />,
  );
  await click(button('Create Project') ?? null);
}
async function fillProject() {
  await fill(field('name'), 'Internal planning');
  await click(combo('Project Manager'));
  await click(option('Morgan'));
  const description = document.querySelector<HTMLTextAreaElement>('textarea[name="description"]')!;
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      description,
      'Plan the work',
    );
    description.dispatchEvent(new Event('input', { bubbles: true }));
    return Promise.resolve();
  });
}

it('shows field errors, focuses the first, and clears an edited field error', async () => {
  await openCreate(false);
  await submit(dialog());
  expect(dialog().textContent).toContain('Enter a project name');
  expect(dialog().textContent).toContain('Choose a project manager');
  expect(dialog().textContent).toContain('Enter a description');
  expect(dialog().textContent).not.toContain('Invalid uuid');
  expect(field('name')?.getAttribute('aria-invalid')).toBe('true');
  expect(document.activeElement).toBe(field('name'));
  expect(combo('Project Manager')?.getAttribute('aria-invalid')).toBe('true');
  await fill(field('name'), 'New project');
  expect(field('name')?.getAttribute('aria-invalid')).toBeNull();
});

it('submits a project with no customer and a description', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(
      Response.json({ ...project, customerPartyId: null, scope: 'Plan the work' }),
    );
  vi.stubGlobal('fetch', fetch);
  await openCreate(false);
  await fillProject();
  await fill(combo('Customer'), 'Existing');
  await click(option('Existing customer'));
  expect(combo('Customer')?.value).toBe('Existing customer');
  await fill(combo('Customer'), '');
  await submit(dialog());
  expect(fetch.mock.calls[0]?.[0]).toBe('/api/projects');
  expect(fetch.mock.calls[0]?.[1]?.method).toBe('POST');
  const body = fetch.mock.calls[0]?.[1]?.body;
  if (typeof body !== 'string') throw new Error('Expected JSON request body');
  expect(JSON.parse(body)).toMatchObject({
    name: 'Internal planning',
    customerPartyId: null,
    projectManagerUserId: ID,
    description: 'Plan the work',
  });
});

it('sends the business category on manual create', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
    Response.json({
      ...project,
      businessCategory: 'consulting',
      customerPartyId: null,
      scope: 'Plan the work',
    }),
  );
  vi.stubGlobal('fetch', fetch);
  await openCreate(false);
  expect(field('businessCategory')).toBeTruthy();
  expect(
    field('businessCategory')?.parentElement?.querySelector('button')?.textContent?.trim(),
  ).toBe('Not set');
  await fillProject();
  await choose(dialog(), 'businessCategory', 'Consulting');
  await submit(dialog());
  const body = fetch.mock.calls[0]?.[1]?.body;
  if (typeof body !== 'string') throw new Error('Expected JSON request body');
  expect(JSON.parse(body)).toMatchObject({ businessCategory: 'consulting' });
});

it.each([true, false])(
  'shows Add Customer only with the live write grant (%s)',
  async (granted) => {
    await openCreate(granted);
    await click(combo('Customer'));
    expect(Boolean(option('Add Customer'))).toBe(granted);
    await fill(combo('Customer'), 'New customer');
    expect(Boolean(option('Add Customer "New customer"'))).toBe(granted);
  },
);

it('quick-creates a customer with the organization and contact names, leaving address, email and website optional', async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(
      Response.json({
        id: NEW_CUSTOMER_ID,
        number: 'CUS-1',
        legalName: 'New customer',
        website: 'https://example.com/',
        panVatNo: null,
        industry: null,
        relationship: 'prospect',
        ownerUserId: null,
        defaultCurrency: null,
        country: 'NP',
        address: null,
        mergedIntoId: null,
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
      }),
    )
    .mockResolvedValueOnce(Response.json(project));
  vi.stubGlobal('fetch', fetch);
  await openCreate(true);
  await fillProject();
  await fill(combo('Customer'), 'New customer');
  await click(option('Add Customer "New customer"'));
  expect(field('legalName')?.value).toBe('New customer');
  const quick = document
    .querySelector<HTMLElement>('#quick-create-customer')!
    .closest<HTMLElement>('[role="dialog"]')!;
  await submit(quick);
  expect(quick.textContent).toContain('Enter a contact name');
  expect(quick.textContent).not.toContain('Invalid input');
  expect(document.activeElement).toBe(field('contact.fullName'));
  await fill(field('contact.fullName'), 'Customer contact');
  await fill(field('website'), 'example.com');
  expect(field('website')?.getAttribute('aria-invalid')).toBeNull();
  await submit(quick);
  expect(fetch.mock.calls[0]?.[0]).toBe('/api/customers');
  const createdBody = fetch.mock.calls[0]?.[1]?.body;
  if (typeof createdBody !== 'string') throw new Error('Expected JSON request body');
  expect(JSON.parse(createdBody)).toEqual({
    legalName: 'New customer',
    website: 'https://example.com/',
    country: 'NP',
    relationship: 'prospect',
    contact: { fullName: 'Customer contact', country: 'NP', phones: [] },
  });
  expect(document.querySelector('#quick-create-customer')).toBeNull();
  expect(field('name')?.value).toBe('Internal planning');
  expect(combo('Customer')?.value).toBe('New customer');
  expect(document.querySelector<HTMLTextAreaElement>('textarea[name="description"]')?.value).toBe(
    'Plan the work',
  );
  await submit(dialog());
  const body = fetch.mock.calls[1]?.[1]?.body;
  if (typeof body !== 'string') throw new Error('Expected JSON request body');
  expect(JSON.parse(body)).toMatchObject({
    name: 'Internal planning',
    customerPartyId: NEW_CUSTOMER_ID,
    projectManagerUserId: ID,
    description: 'Plan the work',
  });
});

it('quick-create refuses half an address and a bad website, and names the field to fix', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal('fetch', fetch);
  await openCreate(true);
  await fill(combo('Customer'), 'New customer');
  await click(option('Add Customer "New customer"'));
  const quick = document
    .querySelector<HTMLElement>('#quick-create-customer')!
    .closest<HTMLElement>('[role="dialog"]')!;
  await fill(field('contact.fullName'), 'Customer contact');
  await fill(field('address.line'), 'Street');
  await fill(field('website'), 'not a website');
  await submit(quick);
  expect(quick.textContent).toContain('Enter a city');
  expect(quick.textContent).toContain(
    'Enter a website address like example.com or https://example.com',
  );
  expect(fetch).not.toHaveBeenCalled();
  await fill(field('address.city'), 'Kathmandu');
  expect(field('address.line')?.getAttribute('aria-invalid')).toBeNull();
  await submit(quick);
  expect(quick.textContent).toContain(
    'Enter a website address like example.com or https://example.com',
  );
  expect(fetch).not.toHaveBeenCalled();
});

it('labels internal projects on the list and detail header', async () => {
  vi.mocked(listProjects).mockResolvedValueOnce({
    items: [{ ...project, customerPartyId: null }],
    total: 1,
  });
  mounted = await mountForm(await ProjectsPage({ searchParams: Promise.resolve({}) }));
  expect(mounted.container.querySelector('tbody')?.textContent).toContain('Internal');
  await mounted.unmount();
  vi.mocked(getProject).mockResolvedValueOnce({ ...project, customerPartyId: null });
  mounted = await mountForm(
    await ProjectLayout({ params: Promise.resolve({ id: ID }), children: null }),
  );
  expect(mounted.container.textContent).toContain('Internal');
});
