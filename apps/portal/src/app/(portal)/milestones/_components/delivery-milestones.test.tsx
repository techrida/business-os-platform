// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import { DEFAULT_PORTAL_DISPLAY } from '@/lib/display';
import MilestonesPage from '../page';

const api = vi.hoisted(() => ({
  projects: vi.fn(),
  milestones: vi.fn(),
  documents: vi.fn(),
  me: vi.fn(),
  orders: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(url);
  },
  usePathname: () => '/milestones',
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  getMe: api.me,
}));
vi.mock('@/lib/session', () => ({
  getSession: () => Promise.resolve({ orgKind: 'customer', roles: ['customer_user'] }),
}));
vi.mock('@/lib/api.billing', () => ({ listPortalSalesOrders: api.orders }));
vi.mock('@/lib/portal-display', () => ({ getPortalDisplay: () => DEFAULT_PORTAL_DISPLAY }));
vi.mock('@/lib/api-projects', () => ({
  listPortalProjects: api.projects,
  listPortalProjectMilestones: api.milestones,
  listPortalProjectDocuments: api.documents,
}));
vi.mock('@bos/pdf-viewer', () => ({ PdfPages: ({ title }: { title: string }) => <p>{title}</p> }));

const project = {
  id: '11111111-1111-4111-8111-111111111111',
  code: 'P-1',
  name: 'Rollout',
  status: 'in_progress',
  progressPct: 0,
};
const milestone = {
  id: '22222222-2222-4222-8222-222222222222',
  title: 'Handover',
  dueDate: '2026-12-04',
  status: 'delivered',
  requiresCustomerSignOff: true,
  deliverables: [],
};
const doc = {
  id: '33333333-3333-4333-8333-333333333333',
  documentId: '44444444-4444-4444-8444-444444444444',
  fileName: 'delivery.pdf',
  kind: 'acceptance_evidence',
  sharedBy: 'customer',
  createdAt: '2026-12-01T00:00:00Z',
};
const base = `/api/projects/${project.id}`;
const fetchMock = vi.fn<typeof fetch>();
let root: Root;
let host: HTMLDivElement;
function interact(action: () => void) {
  return act(() => Promise.resolve(action()));
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', fetchMock.mockReset());
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  api.projects.mockResolvedValue([project]);
  api.milestones.mockResolvedValue([milestone]);
  api.documents.mockResolvedValue([]);
  api.me.mockResolvedValue({
    permissions: [{ permission: 'portal.uat.sign_off' }, { permission: 'portal.document.upload' }],
  });
  api.orders.mockResolvedValue([]);
});
afterEach(async () => {
  await interact(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function render() {
  const page = await MilestonesPage();
  await interact(() => root.render(page));
}
function button(label: string) {
  const result = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === label);
  if (!result) throw new Error(`Missing ${label}`);
  return result;
}
async function click(label: string) {
  await interact(() => button(label).click());
}
async function attach() {
  fetchMock.mockResolvedValueOnce(
    Response.json({
      documentId: doc.documentId,
      filename: doc.fileName,
      status: 'clean',
      scannedAt: null,
    }),
  );
  const file = new File(['example'], doc.fileName, { type: 'application/pdf' });
  const picker = host.querySelector('input[type=file]')!;
  Object.defineProperty(picker, 'files', { value: [file] });
  await interact(() => {
    picker.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(fetchMock).toHaveBeenCalledWith(
    `${base}/files/project_shared_document/${project.id}`,
    expect.objectContaining({ method: 'POST', body: file }),
  );
}
it('renders delivery and payment schedules together', async () => {
  api.orders.mockResolvedValue([
    {
      id: 'order',
      number: 'SO-17',
      confirmedAt: null,
      status: 'confirmed',
      currency: 'NPR',
      total: '24.00',
      milestones: [],
    },
  ]);
  await render();
  expect([...host.querySelectorAll('h2')].map((h) => h.textContent)).toEqual([
    'Project delivery milestones',
    'Payment schedule milestones',
  ]);
  expect(host.querySelector('h3 a')?.getAttribute('href')).toBe(`/projects/${project.id}`);
  expect(host.textContent).toContain('Handover');
  expect(host.textContent).toContain('SO-17');
});
it('uploads and publishes evidence and previews the newly shared document', async () => {
  await render();
  await click('Upload evidence');
  await attach();
  fetchMock.mockResolvedValueOnce(Response.json(doc));
  await click('Share evidence');
  expect(fetchMock).toHaveBeenLastCalledWith(
    `${base}/documents`,
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ documentId: doc.documentId, kind: 'acceptance_evidence' }),
    }),
  );
  expect(new Headers(fetchMock.mock.lastCall?.[1]?.headers).get('Idempotency-Key')).toMatch(
    /^[0-9a-f-]{36}$/i,
  );
  expect(host.textContent).toContain('Delivery evidence shared.');
  fetchMock.mockResolvedValueOnce(
    new Response('example', { headers: { 'Content-Type': 'application/pdf' } }),
  );
  await click(doc.fileName);
  expect(fetchMock).toHaveBeenLastCalledWith(
    `${base}/documents/${doc.documentId}/preview`,
    expect.anything(),
  );
  expect(host.querySelector('dialog')?.textContent).toContain('Preview of delivery.pdf');
});
it('requires evidence and confirmation before showing the accepted milestone', async () => {
  await render();
  await click('Sign off');
  expect(button('Sign off milestone').disabled).toBe(true);
  await attach();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  fetchMock.mockResolvedValueOnce(Response.json({ ...milestone, status: 'accepted' }));
  await click('Sign off milestone');
  expect(fetchMock).toHaveBeenLastCalledWith(
    `${base}/milestones/${milestone.id}/sign-off`,
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ signoffDocumentId: doc.documentId }),
    }),
  );
  expect(host.querySelector('article')?.textContent).toContain('Accepted');
  expect(host.textContent).toContain('100% complete');
  expect(host.textContent).toContain('Milestone signed off.');
});
it('offers no sign-off on a milestone that is not delivered', async () => {
  api.milestones.mockResolvedValue([{ ...milestone, status: 'in_progress' }]);
  await render();
  expect(host.textContent).toContain(milestone.title);
  expect(
    [...host.querySelectorAll('button')].some((candidate) => candidate.textContent === 'Sign off'),
  ).toBe(false);
});
it('shows no sign-off to a customer user without the grant', async () => {
  api.me.mockResolvedValue({ permissions: [{ permission: 'portal.document.upload' }] });
  await render();
  expect(host.textContent).toContain(milestone.title);
  expect(host.textContent).not.toContain('Sign off');
  expect(document.querySelector('[role=tooltip]')).toBeNull();
});
it('keeps billing available when projects are forbidden', async () => {
  api.projects.mockRejectedValue(new ApiError(403, 'Denied'));
  await render();
  expect(host.textContent).toContain('No orders yet');
});
it('keeps milestones visible and says so when their shared files fail to load', async () => {
  api.documents.mockRejectedValue(new ApiError(503, 'Busy'));
  await render();
  expect(host.textContent).toContain('Handover');
  expect(host.textContent).toContain('Shared files could not be loaded.');
  expect(host.textContent).not.toContain('No files shared yet.');
  expect(host.querySelector('[role=status]')).toBeNull();
});
it('tells the customer when project milestones could not be loaded, and keeps billing', async () => {
  api.projects.mockRejectedValue(new ApiError(503, 'Busy'));
  await render();
  expect(host.querySelector('[role=status]')?.textContent).toContain(
    'Some project milestones could not be loaded.',
  );
  expect(host.textContent).toContain('No orders yet');
  api.projects.mockResolvedValue([project]);
  api.milestones.mockRejectedValue(new ApiError(500, 'Broken'));
  await render();
  expect(host.querySelector('[role=status]')?.textContent).toContain(
    'Some project milestones could not be loaded.',
  );
});
it('shows the payment schedule without waiting for project lookups', async () => {
  api.orders.mockResolvedValue([]);
  api.documents.mockReturnValue(new Promise(() => {}));
  const page = await Promise.race([
    MilestonesPage(),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('page waited for project lookups')), 500),
    ),
  ]);
  await interact(() => root.render(page));
  expect(host.textContent).toContain('No orders yet');
  expect(host.querySelector('[role=status]')?.textContent).toBe('Loading project milestones…');
});
it('redirects an expired session found by the payment schedule read', async () => {
  api.orders.mockRejectedValue(new ApiError(401, 'Expired'));
  await expect(MilestonesPage()).rejects.toThrow('/auth/login?returnTo=%2Fmilestones');
});
it.each([
  ['Sign off', 'portal.document.upload'],
  ['Upload evidence', 'portal.uat.sign_off'],
] as const)(
  'closes the %s dialog when a refresh takes the grant away, and keeps it closed when it returns',
  async (opener, kept) => {
    await render();
    await click(opener);
    expect(host.querySelector('dialog')).not.toBeNull();
    api.me.mockResolvedValue({ permissions: [{ permission: kept }] });
    await render();
    expect(host.querySelector('dialog')).toBeNull();
    api.me.mockResolvedValue({
      permissions: [
        { permission: 'portal.uat.sign_off' },
        { permission: 'portal.document.upload' },
      ],
    });
    await render();
    expect(host.querySelector('dialog')).toBeNull();
  },
);

it.each(['Sign off', 'Upload evidence'])(
  'keeps the %s dialog open after a click on the backdrop',
  async (opener) => {
    await render();
    await click(opener);
    const dialog = host.querySelector('dialog')!;
    await interact(() => dialog.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(host.querySelector('dialog')).toBe(dialog);
  },
);
