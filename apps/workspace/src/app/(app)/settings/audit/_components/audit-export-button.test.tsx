// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

import { AuditExportButton, EXPORT_TRUNCATED_MESSAGE } from './audit-export-button';

// Export CSV on the audit log (X-S02): the file is saved, and a cut-short export says so.

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ toast }));

const HREF = '/settings/audit/export?actorId=u1';
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  URL.createObjectURL = vi.fn(() => 'blob:audit');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

const exportButton = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Export CSV') ??
  null;

describe('AuditExportButton', () => {
  it('downloads the file and warns when it was cut short', async () => {
    fetchMock.mockResolvedValue(
      new Response('a,b\n', {
        headers: {
          'content-type': 'text/csv',
          'content-disposition': 'attachment; filename="audit-log.csv"',
          'x-bos-export-truncated': 'true',
        },
      }),
    );
    const { container } = await mountForm(<AuditExportButton href={HREF} />);
    await click(exportButton(container));
    await vi.waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(EXPORT_TRUNCATED_MESSAGE, expect.anything()),
    );
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(HREF);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      credentials: 'same-origin',
    });
    expect(URL.createObjectURL).toHaveBeenCalledOnce();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('says so when the file cannot be read', async () => {
    const response = new Response('a,b\n', { headers: { 'content-type': 'text/csv' } });
    vi.spyOn(response, 'blob').mockRejectedValue(new TypeError('network'));
    fetchMock.mockResolvedValue(response);
    const { container } = await mountForm(<AuditExportButton href={HREF} />);
    await click(exportButton(container));
    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'The download did not start. Check your connection and try again.',
        expect.anything(),
      ),
    );
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('shows the refusal text', async () => {
    fetchMock.mockResolvedValue(
      new Response('Your roles do not include exporting the audit log.', {
        status: 403,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      }),
    );
    const { container } = await mountForm(<AuditExportButton href={HREF} />);
    await click(exportButton(container));
    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Your roles do not include exporting the audit log.',
        expect.anything(),
      ),
    );
    expect(toast.warning).not.toHaveBeenCalled();
  });
});
