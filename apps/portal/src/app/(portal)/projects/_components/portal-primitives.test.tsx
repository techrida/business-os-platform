// @vitest-environment jsdom
import { act, StrictMode, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { downloadFile } from '@/components/ui/download-file';
import { DEFAULT_PORTAL_DISPLAY } from '@/lib/display';

import { DirectFileUpload, type UploadedFileItem } from './direct-file-upload';
import { MilestoneSignoffDialog } from './milestone-signoff-dialog';
import { PortalDialog } from './portal-dialog';
import { PortalToastRegion, usePortalToasts } from './portal-toast';
import { ProjectFilePreviewDialog } from './project-file-preview';
import { ProjectMilestones } from './project-milestones';

vi.mock('@bos/pdf-viewer', () => ({
  PdfPages: ({ data }: { data: Uint8Array }) => <p>PDF bytes {data.length}</p>,
}));
vi.mock('@/components/ui/download-file', () => ({
  downloadFile: vi.fn().mockResolvedValue({ ok: true }),
}));

const projectId = '11111111-1111-4111-8111-111111111111';
const milestone = {
  id: '22222222-2222-4222-8222-222222222222',
  title: 'Delivery',
  dueDate: null,
  status: 'delivered' as const,
  requiresCustomerSignOff: true,
  deliverables: [],
};
const uploaded = {
  documentId: '33333333-3333-4333-8333-333333333333',
  versionId: '44444444-4444-4444-8444-444444444444',
  filename: 'receipt.pdf',
  status: 'clean',
  scannedAt: null,
};
let host: HTMLDivElement;
let root: Root;
const fetchMock = vi.fn<typeof fetch>();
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
  vi.useRealTimers();
  vi.clearAllMocks();
});

function interact(action: () => void) {
  return act(() => Promise.resolve(action()));
}

async function render(node: ReactNode) {
  await interact(() => root.render(node));
}
function button(label: string) {
  const match = [...host.querySelectorAll('button')].find(
    (el) => el.textContent === label || el.getAttribute('aria-label') === label,
  );
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}
async function click(label: string) {
  await interact(() => button(label).click());
}

it.each(['cancel', 'backdrop'])('closes on %s and returns focus to the opener', async (via) => {
  function Example() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)}>Open</button>
        <PortalDialog
          open={open}
          onClose={() => setOpen(false)}
          title="Review"
          description="Read the evidence."
          footer={<button>Confirm</button>}
        >
          Evidence
        </PortalDialog>
      </>
    );
  }
  await render(<Example />);
  button('Open').focus();
  await click('Open');
  const dialog = host.querySelector('dialog')!;
  expect(dialog.open).toBe(true);
  expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe(
    'Review',
  );
  expect(document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent).toBe(
    'Read the evidence.',
  );
  expect(dialog.querySelector('footer')?.contains(button('Confirm'))).toBe(true);
  await interact(() => {
    dialog.dispatchEvent(new Event(via === 'cancel' ? 'cancel' : 'click', { bubbles: true }));
  });
  expect(host.querySelector('dialog[open]')).toBeNull();
  expect(document.activeElement).toBe(button('Open'));
});

it('dismisses notifications independently by button or after five seconds', async () => {
  vi.useFakeTimers();
  function Example() {
    const { toasts, addToast, dismissToast } = usePortalToasts();
    return (
      <>
        <button onClick={() => addToast('success', 'File shared')}>Share</button>
        <button onClick={() => addToast('error', 'Upload refused')}>Refusal</button>
        <PortalToastRegion toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }
  await render(<Example />);
  await click('Share');
  await interact(() => {
    vi.advanceTimersByTime(4000);
  });
  await click('Refusal');
  expect(host.querySelector('[role="status"]')?.textContent).toBe('File shared');
  await interact(() => {
    vi.advanceTimersByTime(1000);
  });
  expect(host.querySelector('[role="status"]')).toBeNull();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Upload refused');
  await click('Dismiss notification');
  expect(host.querySelector('li')).toBeNull();
});

async function selectFile() {
  const file = new File(['proof'], uploaded.filename, { type: 'application/pdf' });
  const input = host.querySelector('input[type="file"]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  await interact(() => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  return file;
}

it('uploads on selection, reports busy state, and removes the attached file', async () => {
  const onBusyChange = vi.fn();
  function Example() {
    const [files, onChange] = useState<UploadedFileItem[]>([]);
    return (
      <DirectFileUpload
        projectId={projectId}
        label="Evidence"
        endpoint="/api/proof"
        files={files}
        onChange={onChange}
        onBusyChange={onBusyChange}
      />
    );
  }
  fetchMock.mockResolvedValue(Response.json(uploaded));
  await render(<Example />);
  const file = await selectFile();
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/proof',
    expect.objectContaining({ method: 'POST', body: file }),
  );
  expect(host.textContent).toContain('Not scanned');
  expect(onBusyChange).toHaveBeenCalledWith(true);
  expect(onBusyChange).toHaveBeenLastCalledWith(false);
  await click('Remove receipt.pdf');
  expect(host.textContent).not.toContain('receipt.pdf');
});

it('starts a dropped batch immediately and retains the first attachment when the next upload fails', async () => {
  const onChange = vi.fn();
  fetchMock
    .mockResolvedValueOnce(Response.json(uploaded))
    .mockResolvedValueOnce(Response.json({ error: 'File refused.' }, { status: 422 }));
  await render(
    <DirectFileUpload
      projectId={projectId}
      multiple
      maxFiles={2}
      label="Evidence"
      endpoint="/api/proof"
      files={[]}
      onChange={onChange}
    />,
  );
  const drop = new Event('drop', { bubbles: true, cancelable: true });
  const files = ['receipt.pdf', 'letter.pdf'].map(
    (name) => new File(['bytes'], name, { type: 'application/pdf' }),
  );
  Object.defineProperty(drop, 'dataTransfer', { value: { files } });
  await interact(() => {
    button('Upload').dispatchEvent(drop);
  });
  expect(drop.defaultPrevented).toBe(true);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange).toHaveBeenCalledWith([
    expect.objectContaining({ documentId: uploaded.documentId }),
  ]);
  expect(host.textContent).toContain('File refused.');
});

it.each([
  ['clean', '2026-11-30T01:00:00Z', 'Ready'],
  ['quarantined', null, 'Processing'],
  ['rejected', null, 'Rejected'],
  ['infected', null, 'Rejected'],
] as const)('labels %s with %s as %s', async (status, scannedAt, label) => {
  await render(
    <DirectFileUpload
      projectId={projectId}
      label="Evidence"
      endpoint="/api/proof"
      files={[{ ...uploaded, status, scannedAt }]}
      onChange={vi.fn()}
    />,
  );
  expect(host.textContent).toContain(label);
});

const preview = {
  name: 'Receipt',
  previewUrl: '/receipt/preview',
  downloadUrl: '/receipt/download',
};

it('opens a raster preview with one fetch and a data URL, then downloads the original', async () => {
  fetchMock.mockResolvedValue(
    new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/png' } }),
  );
  await render(
    <StrictMode>
      <ProjectFilePreviewDialog {...preview} />
    </StrictMode>,
  );
  expect(fetchMock).not.toHaveBeenCalled();
  await click('View file');
  await vi.waitFor(() =>
    expect(host.querySelector('dialog img')?.getAttribute('src')).toMatch(
      /^data:image\/png;base64,/,
    ),
  );
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await click('Download');
  expect(downloadFile).toHaveBeenCalledWith(preview.downloadUrl, preview.name);
});

it('draws PDF bytes and keeps Download available for unsupported formats', async () => {
  fetchMock.mockResolvedValueOnce(
    new Response('%PDF', { headers: { 'Content-Type': 'application/pdf' } }),
  );
  await render(<ProjectFilePreviewDialog {...preview} />);
  await click('View file');
  expect(host.textContent).toContain('PDF bytes 4');
  await click('Close dialog');
  fetchMock.mockResolvedValueOnce(
    new Response('This document cannot be previewed.', { status: 415 }),
  );
  await click('View file');
  expect(host.querySelector('dialog img')).toBeNull();
  expect(host.querySelector('dialog')?.textContent).toMatch(/preview/i);
  expect(button('Download').disabled).toBe(false);
});

it('offers no sign-off on a project milestone that is not delivered', async () => {
  const view = (status: 'planned' | 'delivered') => (
    <ProjectMilestones
      projectId={projectId}
      projectName="Rollout"
      milestones={[{ ...milestone, status }]}
      display={DEFAULT_PORTAL_DISPLAY}
      completed={false}
      canSignOff
      onSignedOff={vi.fn()}
    />
  );
  await render(view('planned'));
  expect(host.textContent).toContain(milestone.title);
  expect(
    [...host.querySelectorAll('button')].some((candidate) => candidate.textContent === 'Sign off'),
  ).toBe(false);

  await render(view('delivered'));
  expect(button('Sign off')).toBeDefined();
});

it('retries a refused sign-off using the same upload receipt', async () => {
  const onSignedOff = vi.fn();
  const updated = { ...milestone, status: 'accepted' as const };
  fetchMock
    .mockResolvedValueOnce(Response.json(uploaded))
    .mockResolvedValueOnce(Response.json({ error: 'Evidence is unavailable.' }, { status: 409 }))
    .mockResolvedValueOnce(Response.json(updated));
  await render(
    <MilestoneSignoffDialog
      projectId={projectId}
      projectName="Rollout"
      milestone={milestone}
      open
      onClose={vi.fn()}
      onSignedOff={onSignedOff}
    />,
  );
  expect(button('Sign off milestone').disabled).toBe(true);
  await selectFile();
  expect(fetchMock.mock.calls[0]?.[0]).toBe(
    `/api/projects/${projectId}/files/project_shared_document/${projectId}`,
  );
  await click('Sign off milestone');
  expect(host.textContent).toContain('Evidence is unavailable.');
  expect(onSignedOff).not.toHaveBeenCalled();
  await click('Sign off milestone');
  expect(fetchMock).toHaveBeenLastCalledWith(
    `/api/projects/${projectId}/milestones/${milestone.id}/sign-off`,
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ signoffDocumentId: uploaded.documentId }),
    }),
  );
  expect(onSignedOff).toHaveBeenCalledWith(updated);
});

it('keeps sign-off closed while the evidence is processing and opens it once the scan is clean', async () => {
  vi.useFakeTimers();
  const statusUrl = `/api/projects/${projectId}/uploads/${uploaded.documentId}`;
  const signOffUrl = `/api/projects/${projectId}/milestones/${milestone.id}/sign-off`;
  let scan = 'quarantined';
  fetchMock.mockImplementation((input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === statusUrl)
      return Promise.resolve(
        Response.json({
          documentId: uploaded.documentId,
          versionId: uploaded.versionId,
          status: scan,
          scannedAt: scan === 'clean' ? '2026-12-04T06:12:11Z' : null,
        }),
      );
    if (url === signOffUrl)
      return Promise.resolve(Response.json({ ...milestone, status: 'accepted' }));
    return Promise.resolve(Response.json({ ...uploaded, status: 'quarantined' }));
  });
  const onSignedOff = vi.fn();
  await render(
    <MilestoneSignoffDialog
      projectId={projectId}
      projectName="Rollout"
      milestone={milestone}
      open
      onClose={vi.fn()}
      onSignedOff={onSignedOff}
    />,
  );
  await selectFile();
  expect(host.textContent).toContain('Processing');
  expect(button('Sign off milestone').disabled).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(fetchMock).toHaveBeenCalledWith(statusUrl, expect.anything());
  expect(button('Sign off milestone').disabled).toBe(true);
  scan = 'clean';
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(host.textContent).toContain('Ready');
  expect(button('Sign off milestone').disabled).toBe(false);
  await click('Sign off milestone');
  expect(fetchMock).toHaveBeenLastCalledWith(
    signOffUrl,
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ signoffDocumentId: uploaded.documentId }),
    }),
  );
  expect(onSignedOff).toHaveBeenCalled();
});

it('asks for a new upload when the file is no longer found', async () => {
  vi.useFakeTimers();
  fetchMock.mockImplementation(() =>
    Promise.resolve(Response.json({ error: 'Not found.' }, { status: 404 })),
  );
  const onChange = vi.fn();
  await render(
    <DirectFileUpload
      projectId={projectId}
      label="Evidence"
      endpoint="/api/proof"
      files={[{ ...uploaded, status: 'quarantined' }]}
      onChange={onChange}
    />,
  );
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    'We could not finish checking receipt.pdf. Remove it and upload it again.',
  );
  expect(() => button('Check again')).toThrow();
  expect(host.textContent).toContain('Processing');
  expect(onChange).not.toHaveBeenCalled();
  const calls = fetchMock.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(fetchMock).toHaveBeenCalledTimes(calls);
});

it('offers Check again, without a new upload, when the scan runs past two minutes', async () => {
  vi.useFakeTimers();
  let status = 'quarantined';
  fetchMock.mockImplementation(() => Promise.resolve(Response.json({ ...uploaded, status })));
  function Example() {
    const [files, setFiles] = useState<UploadedFileItem[]>([
      { ...uploaded, status: 'quarantined' },
    ]);
    return (
      <DirectFileUpload
        projectId={projectId}
        label="Evidence"
        endpoint="/api/proof"
        files={files}
        onChange={setFiles}
      />
    );
  }
  await render(<Example />);
  for (let elapsed = 0; elapsed < 122_000; elapsed += 500)
    await act(() => vi.advanceTimersByTimeAsync(500));
  // Not an error: the scan is still running, so the note is a polite status, not an alert.
  const slow = () => host.querySelector('p[role="status"]');
  expect(slow()?.textContent).toBe(
    'Checking receipt.pdf is taking longer than usual. It can take up to 30 minutes.Check again',
  );
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain('Processing');
  // Given up: nothing is asked until the person chooses to check again.
  const calls = fetchMock.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(fetchMock).toHaveBeenCalledTimes(calls);

  status = 'clean';
  await click('Check again');
  expect(slow()).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(fetchMock).toHaveBeenCalledTimes(calls + 1);
  expect(fetchMock.mock.calls.at(-1)?.[0]).toBe(
    `/api/projects/${projectId}/uploads/${uploaded.documentId}`,
  );
  expect(host.textContent).toContain('Not scanned');
  expect(slow()).toBeNull();
});

it('keeps each unconfirmed file’s message until that file is removed', async () => {
  vi.useFakeTimers();
  fetchMock.mockImplementation(() =>
    Promise.resolve(Response.json({ error: 'Not found.' }, { status: 404 })),
  );
  const second = {
    ...uploaded,
    documentId: '55555555-5555-4555-8555-555555555555',
    filename: 'invoice.pdf',
  };
  function Example() {
    const [files, setFiles] = useState<UploadedFileItem[]>([
      { ...uploaded, status: 'quarantined' },
      { ...second, status: 'quarantined' },
    ]);
    return (
      <DirectFileUpload
        projectId={projectId}
        label="Evidence"
        endpoint="/api/proof"
        multiple
        files={files}
        onChange={setFiles}
      />
    );
  }
  await render(<Example />);
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  const alerts = () => [...host.querySelectorAll('[role="alert"]')].map((el) => el.textContent);
  expect(alerts()).toEqual([
    'We could not finish checking receipt.pdf. Remove it and upload it again.',
    'We could not finish checking invoice.pdf. Remove it and upload it again.',
  ]);
  await click('Remove receipt.pdf');
  expect(alerts()).toEqual([
    'We could not finish checking invoice.pdf. Remove it and upload it again.',
  ]);
});
