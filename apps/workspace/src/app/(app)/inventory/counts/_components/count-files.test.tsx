// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

const mocks = vi.hoisted(() => ({ router: { refresh: vi.fn() } }));
vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));

import { CountFiles } from './count-files';

const COUNT_ID = '11111111-1111-4111-8111-111111111111';
const DOCUMENT_ID = '22222222-2222-4222-8222-222222222222';
const FILE = {
  documentId: DOCUMENT_ID,
  filename: 'count-sheet.pdf',
  scanStatus: 'clean' as const,
};

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.router.refresh.mockReset();
  fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('CountFiles', () => {
  it('starts a direct upload when a file is dropped and exposes the upload state', async () => {
    let finish!: (response: Response) => void;
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (finish = resolve)));
    mounted = await mountForm(<CountFiles countId={COUNT_ID} files={[]} readOnly={false} />);
    const zone = mounted.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Choose a count sheet or drop a file"]',
    );
    expect(zone).not.toBeNull();
    const file = new File(['pdf'], 'count-sheet.pdf', { type: 'application/pdf' });
    const event = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { files: [file] } });

    await act(() => Promise.resolve(zone!.dispatchEvent(event)));
    expect(fetchMock).toHaveBeenCalledWith(
      `/inventory/counts/${COUNT_ID}/files`,
      expect.objectContaining({ method: 'POST', body: file }),
    );
    expect(
      mounted.container.querySelector('progress[aria-label="Upload progress"]'),
    ).not.toBeNull();
    expect(mounted.container.textContent).toContain('Uploading…');

    await act(async () => {
      finish(new Response(JSON.stringify({ documentId: DOCUMENT_ID }), { status: 201 }));
      await Promise.resolve();
    });
    expect(mocks.router.refresh).toHaveBeenCalledOnce();
  });

  it('removes a file through the generic document route and refreshes on success', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    mounted = await mountForm(<CountFiles countId={COUNT_ID} files={[FILE]} readOnly={false} />);
    const remove = mounted.container.querySelector<HTMLButtonElement>(
      `button[aria-label="Remove ${FILE.filename}"]`,
    );
    expect(remove).not.toBeNull();

    await click(remove);

    expect(fetchMock).toHaveBeenCalledWith(`/api/documents/${DOCUMENT_ID}`, { method: 'DELETE' });
    expect(mocks.router.refresh).toHaveBeenCalledOnce();
  });

  it('shows a refusal from the generic document route and keeps the file listed', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ error: { message: 'This count no longer accepts files.' } }, { status: 409 }),
    );
    mounted = await mountForm(<CountFiles countId={COUNT_ID} files={[FILE]} readOnly={false} />);
    const remove = mounted.container.querySelector<HTMLButtonElement>(
      `button[aria-label="Remove ${FILE.filename}"]`,
    );
    expect(remove).not.toBeNull();
    await click(remove);
    expect(fetchMock).toHaveBeenCalledWith(`/api/documents/${DOCUMENT_ID}`, { method: 'DELETE' });
    expect(mounted.container.querySelector('[role="alert"]')?.textContent).toContain(
      'This count no longer accepts files.',
    );
    expect(mounted.container.textContent).toContain(FILE.filename);
    expect(mocks.router.refresh).not.toHaveBeenCalled();
  });

  it('hides upload and remove controls when the server marks the files read only', async () => {
    mounted = await mountForm(<CountFiles countId={COUNT_ID} files={[FILE]} readOnly />);
    expect(mounted.container.querySelector('button[aria-label^="Remove "]')).toBeNull();
    expect(mounted.container.querySelector('button[aria-label*="drop a file"]')).toBeNull();
  });
});
