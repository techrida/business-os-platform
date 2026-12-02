// @vitest-environment jsdom
import type { PortalUatSession } from '@bos/contracts';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { DEFAULT_PORTAL_DISPLAY } from '@/lib/display';

import { UatSection } from './uat-section';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const projectId = '11111111-1111-4111-8111-111111111111';
const session: PortalUatSession = {
  id: '22222222-2222-4222-8222-222222222222',
  title: 'Checkout review',
  status: 'sent_to_customer',
  version: 5,
  sentAt: '2026-11-30T19:00:00Z',
  milestoneTitle: 'First delivery',
  testCases: [
    {
      id: '33333333-3333-4333-8333-333333333333',
      title: 'Check receipt',
      steps: 'Open receipt',
      expectedResult: 'Total is visible',
    },
  ],
  observations: [],
  documents: [],
};
const uploaded = {
  documentId: '44444444-4444-4444-8444-444444444444',
  filename: 'evidence.pdf',
  status: 'clean',
  scannedAt: null,
};
const observation: PortalUatSession['observations'][number] = {
  id: '55555555-5555-4555-8555-555555555555',
  description: 'Total is clipped',
  severity: 'major',
  status: 'open',
};
const notify = vi.fn();
const base = `/api/projects/${projectId}`;
const fetchMock = vi.fn<typeof fetch>();
let host: HTMLDivElement;
let root: Root;
let replaceSession: (next: PortalUatSession) => void = () => {};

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
});
afterEach(async () => {
  await interact(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
async function mount(canSignOff = true, completed = false, initial = session) {
  function Example() {
    const [current, setCurrent] = useState(initial);
    replaceSession = setCurrent;
    return (
      <UatSection
        sessions={[current]}
        display={DEFAULT_PORTAL_DISPLAY}
        projectId={projectId}
        canSignOff={canSignOff}
        canObserve
        completed={completed}
        notify={notify}
        onChange={setCurrent}
      />
    );
  }
  await interact(() => root.render(<Example />));
}
function button(label: string) {
  const result = [...host.querySelectorAll('button')].find(
    (item) => item.textContent === label || item.getAttribute('aria-label') === label,
  );
  if (!result) throw new Error(`Button missing: ${label}`);
  return result;
}
async function click(label: string) {
  await interact(() => button(label).click());
}
function selectFor(label: string) {
  const field = [...host.querySelectorAll('label')].find((item) => item.textContent === label);
  const trigger = field?.control;
  const select =
    trigger?.closest('[data-rac]')?.parentElement?.closest('[data-rac]')?.querySelector('select') ??
    trigger?.parentElement?.querySelector('select');
  if (!select) throw new Error(`Select missing: ${label}`);
  return select;
}
async function pick(label: string, value: string) {
  const select = selectFor(label);
  await interact(() => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
async function write(label: string, value: string) {
  const area = [...host.querySelectorAll('label')].find(
    (item) => item.textContent === label,
  )?.control;
  if (!(area instanceof HTMLTextAreaElement)) throw new Error(`Textarea missing: ${label}`);
  await interact(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, value);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function upload() {
  const input = host.querySelector('input[type="file"]')!;
  const file = new File(['proof'], uploaded.filename, { type: 'application/pdf' });
  Object.defineProperty(input, 'files', {
    value: [file],
  });
  await interact(() => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(fetchMock).toHaveBeenCalledWith(
    `${base}/files/uat_package/${session.id}`,
    expect.objectContaining({ method: 'POST', body: file }),
  );
}
function latestBody() {
  const init = fetchMock.mock.calls.at(-1)?.[1];
  if (typeof init?.body !== 'string') throw new Error('Expected a JSON request.');
  return JSON.parse(init.body) as Record<string, unknown>;
}

it('posts evidence and a linked observation, then signs the version the server returned', async () => {
  const observed = { ...session, version: 8, observations: [observation] };
  const signed = { ...observed, version: 9, status: 'accepted_with_observations' };
  fetchMock
    .mockResolvedValueOnce(Response.json(uploaded))
    .mockResolvedValueOnce(Response.json(observed))
    .mockResolvedValueOnce(Response.json(signed));
  await mount();
  for (const text of [
    'Checkout review',
    '1 Dec 2026',
    'First delivery',
    'Check receipt',
    'Open receipt',
    'Total is visible',
  ])
    expect(host.textContent).toContain(text);
  await click('Add observation');
  const options = [...selectFor('Severity').options]
    .map((option) => option.textContent?.trim())
    .filter(Boolean);
  expect(options).toEqual(['Critical', 'Major', 'Minor']);
  await pick('Severity', 'major');
  await pick('Test case', session.testCases[0]!.id);
  await write('Description', observation.description);
  await upload();
  await click('Save observation');
  expect(fetchMock.mock.calls.at(-1)?.[0]).toBe(`${base}/uat/${session.id}/observations`);
  expect(new Headers(fetchMock.mock.calls.at(-1)?.[1]?.headers).get('Idempotency-Key')).toMatch(
    /^[\da-f-]{36}$/i,
  );
  expect(latestBody()).toEqual({
    severity: 'major',
    testCaseId: session.testCases[0]!.id,
    description: observation.description,
    documentIds: [uploaded.documentId],
  });
  expect(host.querySelector('dialog')).toBeNull();
  expect(host.textContent).toContain(observation.description);
  expect(refresh).toHaveBeenCalled();
  await click('Record UAT decision');
  await pick('Decision', 'accept_with_observations');
  await click('Save decision');
  expect(latestBody()).toMatchObject({
    expectedVersion: 8,
    decision: 'accept_with_observations',
    observations: [],
  });
  expect(host.textContent).toContain('With notes');
});

it('closes and confirms the observation was saved when the list cannot reload', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ saved: true, session: null }));
  await mount();
  await click('Add observation');
  await write('Description', observation.description);
  await click('Save observation');
  expect(notify).toHaveBeenCalledWith('Observation saved, but the list could not be reloaded.');
  expect(refresh).toHaveBeenCalledOnce();
  expect(host.querySelector('dialog')).toBeNull();
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('refuses to record a decision on a package that changed after the dialog opened', async () => {
  await mount();
  await click('Record UAT decision');
  await interact(() => replaceSession({ ...session, version: 6, observations: [observation] }));
  await click('Save decision');
  expect(fetchMock).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    'This UAT package changed while you were reviewing it.',
  );
});

it('clears observation rows on Accept and displays the billing refusal until proof is supplied', async () => {
  const message = 'A signed UAT document is required for billing.';
  fetchMock
    .mockResolvedValueOnce(Response.json({ error: message }, { status: 422 }))
    .mockResolvedValueOnce(Response.json(uploaded))
    .mockResolvedValueOnce(Response.json({ ...session, status: 'accepted', version: 6 }));
  await mount();
  await click('Record UAT decision');
  await pick('Decision', 'accept_with_observations');
  await click('Add observation row');
  await write('Description', 'Incorrect rounding');
  await pick('Decision', 'accept');
  expect(host.querySelector('[aria-label="Observation 1"]')).toBeNull();
  await click('Save decision');
  expect(latestBody()).toMatchObject({
    decision: 'accept',
    observations: [],
    signedDocumentId: null,
  });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(message);
  await upload();
  await click('Save decision');
  expect(fetchMock.mock.calls.at(-1)?.[0]).toBe(`${base}/uat/${session.id}/sign-off`);
  expect(latestBody()).toMatchObject({ expectedVersion: 5, signedDocumentId: uploaded.documentId });
  expect(host.querySelector('dialog')).toBeNull();
});

it('requires at least one observation for reject and accept with observations when none exist yet', async () => {
  fetchMock
    .mockResolvedValueOnce(
      Response.json({ error: 'Please review this observation.' }, { status: 409 }),
    )
    .mockResolvedValueOnce(Response.json({ ...session, status: 'rejected', version: 6 }));
  await mount();
  await click('Record UAT decision');
  await pick('Decision', 'accept_with_observations');
  await click('Save decision');
  expect(fetchMock).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    'Add an observation before accepting with observations.',
  );
  await pick('Decision', 'reject');
  await write('Comment', 'Checkout did not complete');
  await click('Save decision');
  expect(fetchMock).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    'Add an observation before rejecting.',
  );
  await click('Add observation row');
  await pick('Severity', 'critical');
  await write('Description', 'Receipt unavailable');
  await click('Save decision');
  expect(latestBody()).toMatchObject({
    decision: 'reject',
    comment: 'Checkout did not complete',
    observations: [{ description: 'Receipt unavailable', severity: 'critical', testCaseId: null }],
  });
  await click('Remove observation 1');
  await click('Save decision');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await click('Add observation row');
  await pick('Severity', 'major');
  await write('Description', 'Total row overflows');
  await click('Save decision');
  expect(latestBody()).toMatchObject({
    decision: 'reject',
    comment: 'Checkout did not complete',
    observations: [{ description: 'Total row overflows', severity: 'major', testCaseId: null }],
  });
  expect(host.textContent).toContain('Rejected');
});

it('keeps observation entry available to a customer user and hides the UAT decision', async () => {
  await mount(false);
  expect(button('Add observation').disabled).toBe(false);
  expect(host.textContent).not.toContain('Record UAT decision');
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
});

it('hides both write actions on a completed project', async () => {
  await mount(true, true);
  expect(host.textContent).not.toContain('Record UAT decision');
  expect(host.textContent).not.toContain('Add observation');
});

it('lists the package files with a preview beside the decision, even after the decision', async () => {
  const plan = { documentId: '66666666-6666-4666-8666-666666666666', fileName: 'test-plan.pdf' };
  const screens = { documentId: '77777777-7777-4777-8777-777777777777', fileName: 'screens.png' };
  const packaged = {
    ...session,
    documents: [
      { ...plan, scanned: false },
      { ...screens, scanned: true },
    ],
  };
  fetchMock.mockResolvedValueOnce(
    new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } }),
  );
  await mount(true, false, packaged);
  const files = [...host.querySelectorAll('section')].find(
    (item) => item.querySelector('h4')?.textContent === 'Package files',
  );
  if (!files) throw new Error('Package files section missing');
  const rows = [...files.querySelectorAll('li')];
  expect(rows.map((row) => row.textContent)).toEqual([
    'test-plan.pdfNot scannedPreview',
    'screens.pngPreview',
  ]);
  expect(rows.map((row) => row.querySelector('button')?.getAttribute('aria-label'))).toEqual([
    'Preview test-plan.pdf',
    'Preview screens.png',
  ]);
  expect(host.textContent).not.toMatch(/virus|scanned clean|safe/i);
  expect(button('Record UAT decision')).toBeDefined();
  await interact(() => rows[1]!.querySelector('button')!.click());
  expect(fetchMock).toHaveBeenCalledWith(
    `${base}/documents/${screens.documentId}/preview`,
    expect.objectContaining({ credentials: 'same-origin' }),
  );
  expect(host.querySelector('dialog')?.textContent).toContain('screens.png');

  await interact(() => root.unmount());
  root = createRoot(host);
  await mount(true, false, { ...packaged, status: 'accepted' });
  expect(host.textContent).toContain('test-plan.pdf');
  expect(host.textContent).not.toContain('Record UAT decision');
});

it('puts the UAT actions in the package header, above the test cases and files', async () => {
  await mount();
  const header = host.querySelector('article > header')!;
  const cases = [...host.querySelectorAll('h4')].find((h) => h.textContent === 'Test cases')!;
  for (const label of ['Add observation', 'Record UAT decision']) {
    const action = button(label);
    expect(header.contains(action)).toBe(true);
    expect(action.compareDocumentPosition(cases) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
});
