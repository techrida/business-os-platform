// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { click, fill, mountForm, settle } from '@/test/form-interactions';
import { PmCyclesView } from './pm-cycles-view';
import { PmMilestonesView } from './pm-milestones-view';
import { NAME_UNAVAILABLE } from '@/lib/pm-names';
import type {
  MilestoneDto,
  PmBillingScheduleLine,
  PmBoardInitialData,
  PmCapabilities,
  PmCycleDto,
  PmPortalComment,
  PmStateDto,
  PmUploadedFile,
  PmWorkItemDto,
  ProjectDto,
} from './pm-types';

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const now = '2026-11-20T12:00:00Z';
const self = id(2);
const project: ProjectDto = {
  id: id(1),
  code: 'PR-19',
  name: 'Service delivery',
  status: 'active',
  origin: 'manual',
  type: 'service',
  businessCategory: null,
  customerPartyId: id(3),
  customerContactId: null,
  salesOrderId: id(4),
  quotationId: null,
  handoverId: null,
  projectManagerUserId: self,
  departmentId: null,
  scope: '',
  plannedStart: null,
  plannedEnd: null,
  contractValue: '900.00',
  currency: 'USD',
  contractValueNpr: '121500.00',
  baselineBudgetApprovedAt: null,
  planVersion: 1,
  cancelledAt: null,
  cancelReason: null,
  team: [],
  closure: [],
  version: 1,
  createdAt: now,
  updatedAt: now,
};
const capabilities: PmCapabilities = {
  currentUserId: self,
  isProjectManager: true,
  projectEditable: true,
  canWriteWorkItems: true,
  canProgressWorkItems: true,
  canMoveWorkItems: true,
  canAssignOnCreate: true,
  canAssignWorkItems: true,
  canWriteViews: true,
  canWriteMilestones: true,
  canWriteCycles: true,
  workItemUploads: 'every_item',
  canShareDocuments: true,
};
const cycle: PmCycleDto = {
  id: id(5),
  projectId: project.id,
  name: 'Iteration one',
  startDate: null,
  endDate: null,
  version: 7,
};
const milestone: MilestoneDto = {
  id: id(6),
  projectId: project.id,
  seq: 1,
  title: 'Customer handover',
  description: null,
  dueDate: '2026-12-02',
  status: 'delivered',
  customerVisible: true,
  requiresCustomerSignOff: true,
  salesOrderScheduleLineSeq: 2,
  billableMarkedAt: null,
  version: 4,
  deliverables: (['accepted', 'delivered', 'pending'] as const).map((status, index) => ({
    id: id(30 + index),
    title: ['Runbook', 'Manual', 'Walkthrough'][index]!,
    description: null,
    dueDate: null,
    status,
    documentIds: [],
  })),
};
const line: PmBillingScheduleLine = {
  id: id(7),
  salesOrderId: id(4),
  seq: 2,
  label: 'Final handover',
  trigger: 'delivery',
  percent: null,
  amount: '900.00',
  status: 'invoiced',
  billableEvidenceDocumentId: null,
  billableMarkedAt: now,
  invoiceId: id(8),
};
const states: PmStateDto[] = (['completed', 'started', 'cancelled'] as const).map((group, i) => ({
  id: id(40 + i),
  projectId: project.id,
  name: group,
  group,
  color: '#111111',
  sequence: i,
  isDefault: false,
}));
const workItems: PmWorkItemDto[] = states.map((state, i) => ({
  id: id(50 + i),
  projectId: project.id,
  sequenceId: i + 1,
  name: 'Item ' + i,
  descriptionHtml: '',
  stateId: state.id,
  priority: 'none',
  startDate: null,
  targetDate: null,
  sortOrder: i + 1,
  parentId: null,
  milestoneId: milestone.id,
  cycleId: cycle.id,
  estimateHours: null,
  assigneeUserIds: [],
  labelIds: [],
  completedAt: null,
  version: 1,
  updatedAt: now,
}));
const base = '/api/pm/projects/' + project.id;
const file: PmUploadedFile = {
  documentId: id(9),
  versionId: id(10),
  filename: 'Handover.pdf',
  sizeBytes: 8,
  mimeType: 'application/pdf',
  declaredMime: 'application/pdf',
  status: 'clean',
};
const mine: PmPortalComment = {
  projectId: project.id,
  id: id(11),
  authorKind: 'staff',
  authorUserId: self,
  body: 'Ready for review.',
  createdAt: now,
};
const others: PmPortalComment[] = [
  { ...mine, id: id(12), authorKind: 'customer', authorUserId: id(15), body: 'Customer reply.' },
  { ...mine, id: id(13), authorUserId: id(16), body: 'Another staff reply.' },
];
const milestoneProps: Pick<
  PmBoardInitialData,
  | 'project'
  | 'capabilities'
  | 'milestones'
  | 'workItems'
  | 'billingSchedule'
  | 'team'
  | 'portalComments'
  | 'sharedDocuments'
> = {
  project,
  capabilities,
  milestones: [milestone],
  workItems,
  billingSchedule: [line],
  portalComments: [],
  sharedDocuments: [],
  team: [
    {
      userId: self,
      displayName: 'Amrita Shah',
      department: null,
      jobTitle: null,
      projectRole: 'Manager',
    },
  ],
};
const cycleProps = { project, capabilities, cycles: [cycle], states, workItems };
const request = vi.fn<typeof fetch>();
let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  request.mockReset();
  vi.stubGlobal('fetch', request);
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  vi.unstubAllGlobals();
});

function button(label: RegExp, within: ParentNode = document): HTMLButtonElement {
  const found = Array.from(within.querySelectorAll('button')).find((element) =>
    label.test(element.textContent?.trim() || element.getAttribute('aria-label') || ''),
  );
  if (!found) throw new Error('Missing button ' + label);
  return found;
}
const blocked = (element: HTMLButtonElement) =>
  element.disabled || element.getAttribute('aria-disabled') === 'true';

function dialog() {
  const found = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!found) throw new Error('Expected an open confirmation or form dialog');
  return found;
}

async function selectFile(status: PmUploadedFile['status']) {
  request.mockResolvedValueOnce(Response.json({ ...file, status }));
  const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
  const chosen = new File(['handover'], file.filename, { type: file.mimeType });
  Object.defineProperty(input, 'files', { configurable: true, value: [chosen] });
  await act(() => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return Promise.resolve();
  });
  expect(request).toHaveBeenCalledWith(
    base + '/documents',
    expect.objectContaining({
      method: 'POST',
      body: chosen,
    }),
  );
  const headers = new Headers(request.mock.lastCall?.[1]?.headers);
  expect(headers.get('x-owner-type')).toBe('project_shared_document');
  expect(headers.get('x-owner-id')).toBe(project.id);
}

function lastRequestBody(): unknown {
  const body = request.mock.lastCall?.[1]?.body;
  if (typeof body !== 'string') throw new Error('Expected a JSON request body');
  return JSON.parse(body);
}

function checkProgress(done: number, total: number) {
  const bar = document.querySelector('progress, [role="progressbar"]');
  expect(bar).not.toBeNull();
  const value = Number(bar!.getAttribute('value') ?? bar!.getAttribute('aria-valuenow'));
  const max = Number(bar!.getAttribute('max') ?? bar!.getAttribute('aria-valuemax') ?? 100);
  expect(value / max).toBeCloseTo(done / total, 2);
  expect(document.body.textContent).toMatch(new RegExp(done + '\\s*(?:/|of)\\s*' + total, 'i'));
}

it('leaves milestone project navigation to the shared layout', async () => {
  mounted = await mountForm(<PmMilestonesView {...milestoneProps} />);
  expect(
    mounted.container.querySelector('main, h1, nav[aria-label="Project navigation"]'),
  ).toBeNull();
  expect(button(/new milestone/i)).toBeDefined();
});

it('leaves cycle project navigation to the shared layout', async () => {
  mounted = await mountForm(<PmCyclesView {...cycleProps} />);
  expect(
    mounted.container.querySelector('main, h1, nav[aria-label="Project navigation"]'),
  ).toBeNull();
  expect(button(/new cycle/i)).toBeDefined();
});

it('shows the linked schedule status and amount, counts delivered and accepted deliverables, and links its work', async () => {
  mounted = await mountForm(<PmMilestonesView {...milestoneProps} />);
  const text = mounted.container.textContent;
  expect(text).toContain('Schedule line #2');
  expect(text).toContain('Invoiced');
  expect(text).toMatch(/USD|\$/);
  expect(text).toContain('900');
  for (const title of ['Runbook', 'Manual', 'Walkthrough']) expect(text).toContain(title);
  checkProgress(2, 3);
  expect(
    mounted.container.querySelector(
      `a[href="/projects/${project.id}/board?milestone=${milestone.id}"]`,
    )?.textContent,
  ).toContain('3');
});

it('uploads a clean file, explicitly publishes its selected kind, and confirms revocation', async () => {
  mounted = await mountForm(<PmMilestonesView {...milestoneProps} />);
  await selectFile('clean');
  expect(request).toHaveBeenCalledTimes(1);
  const publish = button(/publish to customer portal/i);
  expect(blocked(publish)).toBe(false);
  await click(document.querySelector('button[aria-haspopup="listbox"]'));
  const kind = Array.from(document.querySelectorAll('[role="option"]')).find((opt) =>
    /purchase order/i.test(opt.textContent ?? ''),
  );
  await click(kind ?? null);
  const published = {
    id: id(20),
    projectId: project.id,
    documentId: file.documentId,
    kind: 'purchase_order',
    sharedBy: 'staff',
    sharedByUserId: self,
    createdAt: now,
  };
  request.mockResolvedValueOnce(Response.json(published));
  await click(publish);
  expect(request).toHaveBeenLastCalledWith(
    base + '/shared-documents',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ documentId: file.documentId, kind: 'purchase_order' }),
    }),
  );
  expect(mounted.container.textContent).toContain('Published');
  expect(mounted.container.textContent).toMatch(/purchase order/i);
  await click(button(/revoke from portal/i));
  expect(request).toHaveBeenCalledTimes(2);
  request.mockResolvedValueOnce(new Response(null, { status: 204 }));
  await click(button(/revoke/i, dialog()));
  expect(request).toHaveBeenLastCalledWith(
    base + '/shared-documents/' + file.documentId,
    expect.objectContaining({ method: 'DELETE' }),
  );
});

it('blocks publishing while a second shared document is uploading, then publishes its returned ID', async () => {
  mounted = await mountForm(<PmMilestonesView {...milestoneProps} />);
  await selectFile('clean');
  let resolveUpload!: (response: Response) => void;
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveUpload = resolve;
    }),
  );
  const nextFile = { ...file, documentId: id(72), filename: 'Checklist.pdf' };
  const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
  const chosen = new File(['checklist'], nextFile.filename, { type: nextFile.mimeType });
  Object.defineProperty(input, 'files', { configurable: true, value: [chosen] });
  await act(() => Promise.resolve(input.dispatchEvent(new Event('change', { bubbles: true }))));
  const firstPublish = button(/publish to customer portal/i);
  expect(blocked(firstPublish)).toBe(true);
  await click(firstPublish);
  expect(request).toHaveBeenCalledTimes(2);

  await act(() => Promise.resolve(resolveUpload(Response.json(nextFile))));
  expect(blocked(button(/publish to customer portal/i))).toBe(false);
  const row = Array.from(document.querySelectorAll('li')).find((li) =>
    li.textContent?.includes(nextFile.filename),
  );
  if (!row) throw new Error('Missing uploaded document row');
  const publish = button(/publish to customer portal/i, row);
  expect(blocked(publish)).toBe(false);
  request.mockResolvedValueOnce(
    Response.json({
      id: id(73),
      projectId: project.id,
      documentId: nextFile.documentId,
      kind: 'deliverable',
      sharedBy: 'staff',
      sharedByUserId: self,
      createdAt: now,
    }),
  );
  await click(publish);
  expect(request).toHaveBeenLastCalledWith(
    base + '/shared-documents',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ documentId: nextFile.documentId, kind: 'deliverable' }),
    }),
  );
});

it.each(['quarantined', 'infected'] as const)(
  'explains why a %s file cannot be published',
  async (status) => {
    mounted = await mountForm(<PmMilestonesView {...milestoneProps} />);
    await selectFile(status);
    const publish = button(/publish to customer portal/i);
    expect(blocked(publish)).toBe(true);
    const trigger = publish.closest<HTMLElement>('[tabindex="0"]') ?? publish;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    await act(() => Promise.resolve(trigger.focus()));
    await settle();
    expect(document.querySelector('[role=tooltip]')?.textContent).toContain(
      'Wait for virus scan to pass before publishing to the customer portal',
    );
    await click(publish);
    expect(request).toHaveBeenCalledTimes(1);
  },
);

it('posts a customer-visible staff comment and deletes only the signed-in author’s comment after confirmation', async () => {
  mounted = await mountForm(<PmMilestonesView {...milestoneProps} portalComments={others} />);
  expect(mounted.container.textContent).toContain(
    'Comments posted here are visible to the customer in the Customer Portal.',
  );
  expect(
    Array.from(mounted.container.querySelectorAll('button')).filter((b) =>
      /delete/i.test(b.textContent || b.getAttribute('aria-label') || ''),
    ),
  ).toHaveLength(0);
  const textarea = mounted.container.querySelector('textarea')!;
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      textarea,
      mine.body,
    );
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    return Promise.resolve();
  });
  request.mockResolvedValueOnce(Response.json(mine));
  await click(button(/post to portal/i));
  expect(request).toHaveBeenLastCalledWith(
    base + '/portal-comments',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ body: mine.body }),
    }),
  );
  expect(mounted.container.textContent).toContain(mine.body);
  expect(mounted.container.textContent).toContain('Amrita Shah');
  await click(button(/delete/i));
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce(new Response(null, { status: 204 }));
  await click(button(/delete/i, dialog()));
  expect(request).toHaveBeenLastCalledWith(
    base + '/portal-comments/' + mine.id,
    expect.objectContaining({ method: 'DELETE' }),
  );
  expect(mounted.container.textContent).not.toContain(mine.body);
  for (const comment of others) expect(mounted.container.textContent).toContain(comment.body);
});

it('counts cycle progress by state group, creates a cycle and archives the populated cycle at its current version', async () => {
  mounted = await mountForm(<PmCyclesView {...cycleProps} />);
  checkProgress(1, 2);
  expect(blocked(button(/delete/i))).toBe(true);
  expect(
    mounted.container.querySelector(`a[href="/projects/${project.id}/board?cycle=${cycle.id}"]`),
  ).not.toBeNull();
  await click(button(/new cycle/i));
  const form = dialog();
  await fill(form.querySelector('input:not([type=hidden])'), 'Iteration two');
  request.mockResolvedValueOnce(
    Response.json({ ...cycle, id: id(21), name: 'Iteration two', version: 1 }),
  );
  await click(button(/create/i, form));
  expect(request).toHaveBeenLastCalledWith(
    base + '/cycles',
    expect.objectContaining({ method: 'POST' }),
  );
  expect(lastRequestBody()).toMatchObject({
    name: 'Iteration two',
  });
  expect(mounted.container.textContent).toContain('Iteration two');
  const card = Array.from(mounted.container.querySelectorAll('article, li, section, tr')).find(
    (el) =>
      el.textContent?.includes(cycle.name) &&
      !el.textContent.includes('Iteration two') &&
      el.querySelector('button'),
  );
  expect(card).toBeDefined();
  await click(button(/archive/i, card));
  expect(request).toHaveBeenCalledTimes(1);
  request.mockResolvedValueOnce(Response.json({ ...cycle, version: cycle.version + 1 }));
  await click(button(/archive/i, dialog()));
  expect(request).toHaveBeenLastCalledWith(
    base + '/cycles/' + cycle.id + '/archive',
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ expectedVersion: 7 }) }),
  );
  expect(mounted.container.textContent).not.toContain(cycle.name);
});

it.each(['completed', 'cancelled'] as const)(
  'mutes writes and explains a %s project on both pages',
  async (status) => {
    const readOnly = {
      project: { ...project, status },
      capabilities: { ...capabilities, projectEditable: false },
    };
    mounted = await mountForm(<PmMilestonesView {...milestoneProps} {...readOnly} />);
    expect(mounted.container.textContent).toMatch(/read.only/i);
    for (const label of [/new milestone/i, /edit/i, /post to portal/i]) {
      expect(blocked(button(label))).toBe(true);
    }
    await mounted.unmount();
    mounted = await mountForm(<PmCyclesView {...cycleProps} {...readOnly} />);
    expect(mounted.container.textContent).toMatch(/read.only/i);
    for (const label of [/new cycle/i, /edit/i, /archive/i, /delete/i]) {
      expect(blocked(button(label))).toBe(true);
    }
    expect(request).not.toHaveBeenCalled();
  },
);

it('creates an internal milestone with sign-off and a deliverable, then restricts manual acceptance of a linked milestone', async () => {
  mounted = await mountForm(<PmMilestonesView {...milestoneProps} />);
  await click(button(/new milestone/i));
  const creation = dialog();
  await fill(creation.querySelector('input[name=title]'), 'Installation');
  await click(button(/add deliverable/i, creation));
  await fill(creation.querySelector('fieldset input:not([type=hidden])'), 'Checklist');
  request.mockResolvedValueOnce(
    Response.json({
      ...milestone,
      id: id(70),
      seq: 2,
      title: 'Installation',
      customerVisible: false,
      salesOrderScheduleLineSeq: null,
      deliverables: [],
    }),
  );
  await click(button(/create milestone/i, creation));
  expect(request).toHaveBeenLastCalledWith(
    base + '/milestones',
    expect.objectContaining({ method: 'POST' }),
  );
  expect(lastRequestBody()).toMatchObject({
    title: 'Installation',
    customerVisible: false,
    requiresCustomerSignOff: true,
    salesOrderScheduleLineSeq: null,
    deliverables: [{ title: 'Checklist', dueDate: null }],
  });
  await click(button(/edit/i, mounted.container));
  const edit = dialog();
  expect(edit.textContent).toMatch(/customer sign-off/i);
  await click(edit.querySelector('button[aria-haspopup=listbox]'));
  const options = Array.from(document.querySelectorAll('[role=option]'), (opt) => opt.textContent);
  expect(options).toContain('Delivered');
  expect(options).not.toContain('Accepted');
});

it('blocks the customer-shared upload for someone who may upload work-item files but not share project files', async () => {
  mounted = await mountForm(
    <PmMilestonesView
      {...milestoneProps}
      capabilities={{ ...capabilities, workItemUploads: 'every_item', canShareDocuments: false }}
    />,
  );
  expect(blocked(button(/choose files or drop them here/i))).toBe(true);
});

it('opens a previously published image in the version-specific preview and disables revocation without milestone write permission', async () => {
  const image = {
    ...file,
    filename: 'Receipt.png',
    mimeType: 'image/png',
    declaredMime: 'image/png',
  };
  mounted = await mountForm(
    <PmMilestonesView
      {...milestoneProps}
      capabilities={{ ...capabilities, canWriteMilestones: false }}
      sharedDocuments={[
        {
          id: id(71),
          projectId: project.id,
          documentId: file.documentId,
          kind: 'acceptance_evidence',
          sharedBy: 'staff',
          sharedByUserId: self,
          createdAt: now,
          file: image,
        },
      ]}
    />,
  );
  expect(mounted.container.textContent).toContain('Published');
  expect(blocked(button(/revoke from portal/i))).toBe(true);
  await click(button(/preview/i));
  expect(dialog().querySelector('img')?.getAttribute('src')).toBe(
    '/api/documents/' + file.documentId + '/versions/' + file.versionId + '/preview',
  );
});

it('keeps a cycle with archived attachments out of sprint totals and blocks deletion', async () => {
  mounted = await mountForm(
    <PmCyclesView {...cycleProps} workItems={[]} occupiedCycleIds={[cycle.id]} />,
  );
  expect(mounted.container.textContent).toContain('0 of 0 completed');
  expect(blocked(button(/delete/i))).toBe(true);
  expect(blocked(button(/archive/i))).toBe(false);
});

it('shows "Name unavailable" for a comment author the team list could not name', async () => {
  const unnamed = id(17);
  mounted = await mountForm(
    <PmMilestonesView
      {...milestoneProps}
      team={[
        ...milestoneProps.team,
        {
          userId: unnamed,
          displayName: NAME_UNAVAILABLE,
          department: null,
          jobTitle: null,
          projectRole: 'Member',
        },
      ]}
      portalComments={[{ ...mine, id: id(18), authorUserId: unnamed, body: 'Unnamed reply.' }]}
    />,
  );
  expect(mounted.container.textContent).toContain('Name unavailable');
  expect(mounted.container.textContent).not.toContain(unnamed.slice(0, 8));
});
