// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { DEFAULT_PORTAL_DISPLAY } from '@/lib/display';
import { ProjectDetailView, type ProjectCapabilities } from './project-detail-view';

vi.mock('@bos/pdf-viewer', () => ({ PdfPages: () => null }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const id = '11111111-1111-4111-8111-111111111111';
const documentId = '22222222-2222-4222-8222-222222222222';
const date = '2026-12-01T10:30:00Z';
const project = {
  id,
  code: 'P-12',
  name: 'Customer rollout',
  status: 'in_progress' as const,
  projectManagerName: 'Sam',
  plannedStart: null,
  plannedEnd: null,
  progressPct: 0,
  tasks: ['Hidden work item'],
  hourlyRate: 'Secret hourly amount',
  budget: 'Secret budget',
  costs: 'Private charge',
  margin: 'Private margin',
  internalComments: 'Staff discussion',
  assigneeName: 'Staff-only assignee',
};
const milestone = {
  id,
  title: 'First delivery',
  status: 'delivered' as const,
  dueDate: '2026-12-05',
  requiresCustomerSignOff: true,
  deliverables: [{ id, title: 'Design package', status: 'delivered' as const }],
};
const doc = {
  id,
  documentId,
  kind: 'deliverable' as const,
  fileName: 'design.pdf',
  sharedBy: 'staff' as const,
  createdAt: date,
};
const comment = {
  id,
  authorName: 'Kai',
  authorKind: 'customer' as const,
  body: 'Ready to review.',
  createdAt: date,
};
const data: ComponentProps<typeof ProjectDetailView> & { capabilities: ProjectCapabilities } = {
  project,
  display: DEFAULT_PORTAL_DISPLAY,
  milestones: [milestone],
  documents: [doc],
  comments: [comment],
  requests: [
    {
      id,
      version: 1,
      number: 'CR-2',
      title: 'Add a review day',
      description: 'Allow another day for review.',
      status: 'submitted',
      priced: false,
      currency: null,
      amount: null,
      timelineImpactDays: 1,
      requiresSignedAddendum: false,
      createdAt: date,
    },
  ],
  sessions: [
    {
      id,
      version: 1,
      title: 'Acceptance review',
      status: 'sent_to_customer',
      milestoneTitle: milestone.title,
      testCases: [
        { id, title: 'Open package', steps: 'Open the file.', expectedResult: 'Preview appears.' },
      ],
      observations: [],
      documents: [],
      sentAt: date,
    },
  ],
  capabilities: {
    canUpload: true,
    canSignOff: true,
    canComment: true,
    canSubmitCr: true,
    canApproveCr: true,
  },
};

let host: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn<typeof fetch>();
function interact(fn: () => void) {
  return act(() => Promise.resolve(fn()));
}
function button(label: string, container: ParentNode = host) {
  const match = Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent === label,
  );
  if (!match) throw new Error('Missing button ' + label);
  return match;
}
function tab(label: string) {
  const match = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((b) =>
    b.textContent?.startsWith(label),
  );
  if (!match) throw new Error('Missing tab ' + label);
  return match;
}
async function openTab(label: string) {
  await interact(() => tab(label).click());
}
async function upload() {
  const input = host.querySelector('input[type=file]')!;
  Object.defineProperty(input, 'files', {
    value: [new File(['proof'], 'proof.pdf', { type: 'application/pdf' })],
  });
  await interact(() => input.dispatchEvent(new Event('change', { bubbles: true })));
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', fetchMock.mockReset());
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await interact(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it('renders customer-visible project details across five keyboard-accessible tabs', async () => {
  await interact(() => root.render(<ProjectDetailView {...data} />));
  expect(host.querySelector('h1')?.textContent).toBe(project.name);
  expect(host.textContent).toContain('In progress');
  expect(host.textContent).toContain(milestone.deliverables[0]!.title);
  const visible = () => host.querySelector('[role=tabpanel]:not([hidden])')!;
  for (const [label, value] of [
    ['Milestones', milestone.title],
    ['Files', doc.fileName],
    ['Change requests', 'Add a review day'],
    ['UAT', 'Preview appears.'],
    ['Discussion', comment.body],
  ] as const) {
    await openTab(label);
    expect(tab(label).getAttribute('aria-controls')).toBe(visible().id);
    expect(tab(label).getAttribute('aria-selected')).toBe('true');
    expect(visible().textContent).toContain(value);
    expect(host.innerHTML).not.toMatch(
      /Hidden work item|Secret hourly amount|Secret budget|Private charge|Private margin|Staff discussion|Staff-only assignee/i,
    );
    expect(visible().textContent).not.toMatch(
      /\b(tasks?|hourly rates?|budgets?|costs?|margins?)\b/i,
    );
  }
  await interact(() =>
    tab('Discussion').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
    ),
  );
  expect(document.activeElement).toBe(tab('Milestones'));
  expect(tab('Milestones').tabIndex).toBe(0);
});

const receipt = { documentId, filename: 'proof.pdf', status: 'clean', scannedAt: null };
it('reflects a confirmed milestone acceptance in the header and shows a success message', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json(receipt))
    .mockResolvedValueOnce(Response.json({ ...milestone, status: 'accepted' }));
  await interact(() => root.render(<ProjectDetailView {...data} />));
  await interact(() => button('Sign off').click());
  await upload();
  await interact(() => button('Sign off milestone').click());
  expect(host.querySelector('progress')?.value).toBe(100);
  expect(host.textContent).toContain('Milestone signed off.');
  expect(host.querySelector('dialog')).toBeNull();
});

it('publishes an uploaded document using its project owner and updates the Files count', async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json(receipt))
    .mockResolvedValueOnce(
      Response.json({ ...doc, id: documentId, kind: 'other', fileName: 'proof.pdf' }),
    );
  await interact(() => root.render(<ProjectDetailView {...data} />));
  await openTab('Files');
  await interact(() => button('Share file').click());
  await upload();
  await interact(() => button('Share file', host.querySelector('footer')!).click());
  expect(fetchMock.mock.calls[0]?.[0]).toBe(
    `/api/projects/${id}/files/project_shared_document/${id}`,
  );
  const [url, init] = fetchMock.mock.calls[1]!;
  expect(url).toBe(`/api/projects/${id}/documents`);
  expect(new Headers(init?.headers).get('idempotency-key')).toBeTruthy();
  expect(JSON.parse(typeof init?.body === 'string' ? init.body : '')).toEqual({
    kind: 'other',
    documentId,
  });
  expect(tab('Files').textContent).toContain('2');
  expect(host.textContent).toContain('proof.pdf');
});

it('keeps comments chronological and reuses the write key after an unconfirmed post', async () => {
  const newer = {
    ...comment,
    id: documentId,
    createdAt: '2026-12-02T09:00:00Z',
    body: 'Second comment',
  };
  fetchMock.mockRejectedValueOnce(new Error('Connection interrupted')).mockResolvedValueOnce(
    Response.json({
      ...newer,
      id: '33333333-3333-4333-8333-333333333333',
      body: 'Third comment',
      createdAt: '2026-12-03T09:00:00Z',
    }),
  );
  await interact(() => root.render(<ProjectDetailView {...data} comments={[newer, comment]} />));
  await openTab('Discussion');
  expect(host.textContent.indexOf(comment.body)).toBeLessThan(host.textContent.indexOf(newer.body));
  const field = host.querySelector('textarea')!;
  await interact(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      field,
      'Third comment',
    );
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await interact(() => button('Post comment').click());
  expect(host.querySelector('[role=alert]')?.textContent).toBe('Connection interrupted');
  await interact(() => button('Post comment').click());
  const keys = fetchMock.mock.calls.map(([url, init]) => {
    expect(url).toBe(`/api/projects/${id}/comments`);
    return new Headers(init?.headers).get('idempotency-key');
  });
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[0]).toBe(keys[1]);
  expect(field.value).toBe('');
  expect(tab('Discussion').textContent).toContain('3');
});

it('keeps a confirmed UAT decision when an earlier refresh returns', async () => {
  const sent = data.sessions[0]!;
  fetchMock.mockResolvedValueOnce(
    Response.json({ ...sent, status: 'accepted', version: sent.version + 1 }),
  );
  await interact(() => root.render(<ProjectDetailView {...data} />));
  await openTab('UAT');
  await interact(() => button('Record UAT decision').click());
  await interact(() => button('Save decision').click());
  expect(host.textContent).toContain('Accepted');
  await interact(() => root.render(<ProjectDetailView {...data} sessions={[{ ...sent }]} />));
  expect(host.textContent).toContain('Accepted');
  expect(host.textContent).not.toContain('Record UAT decision');
});

it('shows no milestone sign-off to a customer without the sign-off grant', async () => {
  await interact(() =>
    root.render(
      <ProjectDetailView {...data} capabilities={{ ...data.capabilities, canSignOff: false }} />,
    ),
  );
  const panel = host.querySelector('[role=tabpanel]:not([hidden])');
  expect(panel?.textContent).toContain('Milestones');
  expect(panel?.textContent).not.toContain('Sign off');
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
});

it('shows no UAT observation control to a customer without the comment grant', async () => {
  await interact(() =>
    root.render(
      <ProjectDetailView {...data} capabilities={{ ...data.capabilities, canComment: false }} />,
    ),
  );
  await openTab('UAT');
  const panel = host.querySelector('[role=tabpanel]:not([hidden])');
  expect(panel?.textContent).toContain('Acceptance review');
  expect(panel?.textContent).not.toContain('Add observation');
});

it('renders read-only with a reload notice when the permission lookup failed', async () => {
  await interact(() => root.render(<ProjectDetailView {...data} capabilities={null} />));
  expect(host.textContent).toContain('We could not load your permissions');
  await openTab('UAT');
  const panel = host.querySelector('[role=tabpanel]:not([hidden])');
  expect(panel?.textContent).toContain('Acceptance review');
  expect(panel?.textContent).not.toContain('Add observation');
});

it('hides create and sign-off actions on a completed project', async () => {
  await interact(() =>
    root.render(<ProjectDetailView {...data} project={{ ...project, status: 'completed' }} />),
  );
  for (const [section, action] of [
    ['Milestones', 'Sign off'],
    ['Files', 'Share file'],
    ['Change requests', 'Submit change request'],
    ['UAT', 'Add observation'],
    ['Discussion', 'Post comment'],
  ] as const) {
    await openTab(section);
    expect(host.querySelector('[role=tabpanel]:not([hidden])')?.textContent).not.toContain(action);
  }
});

it.each([
  ['Milestones', 'Sign off', 'canSignOff'],
  ['Files', 'Share file', 'canUpload'],
  ['Change requests', 'Submit change request', 'canSubmitCr'],
  ['Change requests', 'Approve or reject', 'canApproveCr'],
  ['UAT', 'Add observation', 'canComment'],
  ['UAT', 'Record UAT decision', 'canSignOff'],
] as const)(
  'closes the %s dialog opened by %s when a refresh takes away %s, and keeps it closed when it returns',
  async (section, opener, capability) => {
    const awaiting = { ...data.requests[0]!, status: 'awaiting_your_approval' as const };
    const props = { ...data, requests: [awaiting] };
    await interact(() => root.render(<ProjectDetailView {...props} />));
    await openTab(section);
    const panel = host.querySelector('[role=tabpanel]:not([hidden])')!;
    await interact(() => button(opener, panel).click());
    expect(host.querySelector('dialog')).not.toBeNull();
    await interact(() =>
      root.render(
        <ProjectDetailView
          {...props}
          capabilities={{ ...data.capabilities, [capability]: false }}
        />,
      ),
    );
    expect(host.querySelector('dialog')).toBeNull();
    // A later refresh that gives the grant back does not reopen the dialog the customer never reopened.
    await interact(() => root.render(<ProjectDetailView {...props} />));
    expect(host.querySelector('dialog')).toBeNull();
  },
);

it.each([
  ['Milestones', 'Sign off'],
  ['Files', 'Share file'],
  ['Change requests', 'Submit change request'],
  ['Change requests', 'Approve or reject'],
  ['UAT', 'Add observation'],
  ['UAT', 'Record UAT decision'],
] as const)(
  'keeps the %s dialog opened by %s, and what was typed in it, after a click on the backdrop',
  async (section, opener) => {
    const awaiting = { ...data.requests[0]!, status: 'awaiting_your_approval' as const };
    await interact(() => root.render(<ProjectDetailView {...data} requests={[awaiting]} />));
    await openTab(section);
    const panel = host.querySelector('[role=tabpanel]:not([hidden])')!;
    await interact(() => button(opener, panel).click());
    const dialog = host.querySelector('dialog')!;
    // Sign off and Share file have no text box; the dialog staying mounted is what keeps their choices.
    const field = dialog.querySelector<HTMLTextAreaElement | HTMLInputElement>(
      'textarea, input:not([type=file]):not([type=hidden]):not([type=radio]):not([type=checkbox])',
    );
    if (field) {
      await interact(() => {
        const proto = Object.getPrototypeOf(field) as object;
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, 'Draft words');
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    await interact(() => dialog.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(host.querySelector('dialog')).toBe(dialog);
    if (field) expect(field.value).toBe('Draft words');
  },
);
