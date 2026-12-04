// @vitest-environment jsdom
import type { PortalChangeRequest } from '@bos/contracts';
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ChangeRequests } from './change-requests';

const projectId = '11111111-1111-4111-8111-111111111111';
const request: PortalChangeRequest = {
  id: '22222222-2222-4222-8222-222222222222',
  version: 7,
  number: 'CR-17',
  title: 'Remove extra fittings',
  description: 'Use the original layout.',
  status: 'awaiting_your_approval',
  priced: true,
  amount: '-120000.00',
  currency: 'NPR',
  timelineImpactDays: -2,
  requiresSignedAddendum: true,
  createdAt: '2026-11-01T00:00:00.000Z',
};
const receipt = {
  documentId: '33333333-3333-4333-8333-333333333333',
  filename: 'appendix.pdf',
  status: 'clean',
  scannedAt: null,
};
const base = `/api/projects/${projectId}`;
const fetchMock = vi.fn<typeof fetch>();
const onChange = vi.fn();
const notify = vi.fn();
let root: Root;
let host: HTMLDivElement;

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
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function render(overrides: Partial<ComponentProps<typeof ChangeRequests>> = {}) {
  await interact(() =>
    root.render(
      <ChangeRequests
        projectId={projectId}
        requests={[request]}
        canSubmitCr
        canApproveCr
        completed={false}
        onChange={onChange}
        notify={notify}
        {...overrides}
      />,
    ),
  );
}

function interact(action: () => void) {
  return act(() => Promise.resolve(action()));
}

function postedBody(): unknown {
  const body = fetchMock.mock.lastCall?.[1]?.body;
  if (typeof body !== 'string') throw new Error('Expected a JSON body.');
  return JSON.parse(body);
}

function button(name: string) {
  const element = [...host.querySelectorAll('button')].find((el) => el.textContent === name);
  if (!element) throw new Error(`Missing button: ${name}`);
  return element;
}
async function click(name: string) {
  await interact(() => button(name).click());
}
async function type(label: string, text: string) {
  const field = [...host.querySelectorAll('label')].find((el) => el.textContent === label)?.control;
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement))
    throw new Error(`Missing field: ${label}`);
  await interact(() => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!;
    setter.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function upload(endpoint: string) {
  const file = new File(['signed'], receipt.filename, { type: 'application/pdf' });
  const picker = host.querySelector('input[type="file"]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [file] });
  fetchMock.mockResolvedValueOnce(Response.json(receipt));
  await interact(() => {
    picker.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(fetchMock).toHaveBeenLastCalledWith(
    endpoint,
    expect.objectContaining({ method: 'POST', body: file }),
  );
}

it('shows the assessed reduction and requires the signed addendum before approval', async () => {
  await render();
  expect(host.textContent).toContain('NPR -1,20,000.00 reduction');
  expect(host.textContent).toContain('-2 days');
  expect(host.textContent).toContain('Signed addendum required');
  await click('Approve or reject');
  expect(host.textContent).toContain(
    'Required because the price change exceeds NPR 100,000 equivalent.',
  );
  expect(button('Record decision').disabled).toBe(true);
  await click('Record decision');
  expect(fetchMock).not.toHaveBeenCalled();
  await upload(`${base}/files/change_request/${request.id}`);
  expect(button('Record decision').disabled).toBe(false);
  const approved = { ...request, version: 8, status: 'approved' };
  fetchMock.mockResolvedValueOnce(Response.json(approved));
  await click('Record decision');
  const [url] = fetchMock.mock.lastCall!;
  expect(url).toBe(`${base}/change-requests/${request.id}/decision`);
  expect(postedBody()).toEqual({
    expectedVersion: 7,
    decision: 'approve',
    comment: '',
    signedAddendumDocumentId: receipt.documentId,
  });
  expect(onChange).toHaveBeenCalledWith(approved);
  expect(host.querySelector('dialog')).toBeNull();
});

it('requires a reason for rejection and shows a version refusal with the draft still open', async () => {
  await render();
  await click('Approve or reject');
  await click('Reject');
  expect(host.querySelector('input[type="file"]')).toBeNull();
  await type('Rejection reason', '  ');
  expect(button('Record decision').disabled).toBe(true);
  await type('Rejection reason', 'We need the original fittings.');
  fetchMock.mockResolvedValueOnce(
    Response.json({ error: 'The change request has changed.' }, { status: 409 }),
  );
  await click('Record decision');
  expect(postedBody()).toEqual({
    expectedVersion: 7,
    decision: 'reject',
    comment: 'We need the original fittings.',
    signedAddendumDocumentId: null,
  });
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('The change request has changed.');
  expect(onChange).not.toHaveBeenCalled();
});

it('allows approval without a file when the assessment makes the addendum optional', async () => {
  await render({ requests: [{ ...request, requiresSignedAddendum: false }] });
  await click('Approve or reject');
  expect(button('Record decision').disabled).toBe(false);
  expect(host.querySelector('dialog')?.textContent).toContain('Signed PO or addendumOptional');
});

it('shares supporting files with the project and reuses the submission key on retry', async () => {
  await render({ requests: [] });
  await click('Submit change request');
  expect(button('Submit request').disabled).toBe(true);
  await type('Title', 'Move delivery');
  await type('Description', 'Change the delivery date.');
  await type('Business justification', 'The site opens later.');
  await upload(`${base}/files/project_shared_document/${projectId}`);
  fetchMock.mockRejectedValueOnce(new Error('Connection interrupted.'));
  await click('Submit request');
  const failed = fetchMock.mock.lastCall![1];
  const key = new Headers(failed?.headers).get('idempotency-key');
  expect(key).toMatch(/^[0-9a-f-]{36}$/i);
  const submitted = { ...request, title: 'Move delivery', status: 'submitted' };
  fetchMock.mockResolvedValueOnce(Response.json(submitted));
  await click('Submit request');
  const [url, init] = fetchMock.mock.lastCall!;
  expect(url).toBe(`${base}/change-requests`);
  expect(init?.method).toBe('POST');
  expect(new Headers(init?.headers).get('idempotency-key')).toBe(key);
  expect(postedBody()).toEqual({
    title: 'Move delivery',
    description: 'Change the delivery date.',
    reason: 'The site opens later.',
    documentIds: [receipt.documentId],
  });
  expect(onChange).toHaveBeenCalledWith(submitted);
  expect(notify).toHaveBeenCalledWith('Change request submitted.');
});

it('waits for a processing supporting file to be scanned clean before submitting', async () => {
  vi.useFakeTimers();
  await render({ requests: [] });
  await click('Submit change request');
  await type('Title', 'Move delivery');
  await type('Description', 'Change the delivery date.');
  await type('Business justification', 'The site opens later.');
  const file = new File(['signed'], receipt.filename, { type: 'application/pdf' });
  const picker = host.querySelector('input[type="file"]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [file] });
  fetchMock
    .mockResolvedValueOnce(Response.json({ ...receipt, status: 'quarantined' }))
    .mockResolvedValueOnce(Response.json({ ...receipt, status: 'quarantined' }))
    .mockResolvedValueOnce(Response.json({ ...receipt, status: 'clean' }));
  await interact(() => {
    picker.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(button('Submit request').disabled).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(button('Submit request').disabled).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(fetchMock).toHaveBeenLastCalledWith(
    `${base}/uploads/${receipt.documentId}`,
    expect.anything(),
  );
  expect(button('Submit request').disabled).toBe(false);
});

it('hides approval without the grant and submission on completed projects', async () => {
  await render({ canApproveCr: false, completed: true });
  expect(host.textContent).not.toContain('Submit change request');
  expect(host.textContent).toContain('Needs approval');
  expect(host.textContent).not.toContain('Approve or reject');
  expect(host.querySelector('dialog')).toBeNull();
});
