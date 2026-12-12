import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const getSession = vi.fn<() => Promise<Session | null>>();
vi.mock('@/lib/session', () => ({ getSession: () => getSession() }));
vi.mock('@/lib/env', () => ({
  getEnv: () => ({ WORKSPACE_PUBLIC_URL: 'https://app.test', API_INTERNAL_URL: 'http://api.test' }),
}));
const previewAttendanceImport =
  vi.fn<
    (
      s: Session,
      q: { deviceId: string; format: string; filename: string },
      bytes: ArrayBuffer,
    ) => Promise<{ id: string }>
  >();
vi.mock('@/lib/api-attendance-imports', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-attendance-imports')>()),
  previewAttendanceImport: (
    s: Session,
    q: { deviceId: string; format: string; filename: string },
    b: ArrayBuffer,
  ) => previewAttendanceImport(s, q, b),
}));

const { POST } = await import('./route');

const ORIGIN = 'https://app.test';
const BATCH = '44444444-4444-4444-8444-444444444444';
const DEVICE = '55555555-5555-4555-8555-555555555555';
const staff: Session = {
  id: 'A'.repeat(43),
  sub: 'u1',
  orgId: 'o1',
  orgKind: 'staff',
  roles: ['hr'],
  accessToken: 'eyJ.secret.sig',
  accessExp: 2_000_000_000,
  createdAt: 1,
  lastSeenAt: 1,
};

async function multipart(
  fields: { deviceId?: string; format?: string; file?: File | null },
  opts: { origin?: string | null } = {},
): Promise<Request> {
  const form = new FormData();
  if (fields.deviceId !== undefined) form.set('deviceId', fields.deviceId);
  if (fields.format !== undefined) form.set('format', fields.format);
  if (fields.file !== undefined && fields.file !== null) form.set('file', fields.file);
  const encoded = new Request(`${ORIGIN}/attendance/imports/upload`, {
    method: 'POST',
    body: form,
  });
  const body = new Uint8Array(await encoded.arrayBuffer());
  const headers: Record<string, string> = {
    'content-type': encoded.headers.get('content-type') ?? '',
    'content-length': String(body.byteLength),
  };
  if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
  return new Request(`${ORIGIN}/attendance/imports/upload`, { method: 'POST', body, headers });
}

const log = (text: string) =>
  new File([text], 'attlog.dat', { type: 'application/octet-stream' });

beforeEach(() => {
  vi.clearAllMocks();
  getSession.mockResolvedValue(staff);
  previewAttendanceImport.mockResolvedValue({ id: BATCH });
});

describe('POST /attendance/imports/upload', () => {
  it('U1 the upload route checks the form and redirects to the preview', async () => {
    // A valid device, format and file go to the API as raw bytes and end on the preview page.
    const good = await POST(
      await multipart({ deviceId: DEVICE, format: 'zk_attlog', file: log('1234567890') }),
    );
    expect(good.status).toBe(303);
    expect(good.headers.get('location')).toBe(`/attendance/imports/${BATCH}`);
    const [, query, bytes] = previewAttendanceImport.mock.calls[0]!;
    expect(query).toEqual({
      deviceId: DEVICE,
      format: 'zk_attlog',
      filename: 'attlog.dat',
    });
    expect(new TextDecoder().decode(bytes)).toBe('1234567890');

    // A format the parsers do not know never reaches the API.
    previewAttendanceImport.mockClear();
    const unknown = await POST(
      await multipart({ deviceId: DEVICE, format: 'xls', file: log('1234567890') }),
    );
    expect(unknown.status).toBe(303);
    expect(unknown.headers.get('location')).toBe(
      '/attendance/imports?error=Choose%20a%20device%20and%20a%20file%20format.',
    );
    expect(previewAttendanceImport).not.toHaveBeenCalled();

    // The API's own refusal message is shown as it is.
    previewAttendanceImport.mockRejectedValue(
      new ApiError(422, 'unreadable', { error: { message: 'The file is empty.' } }),
    );
    const refused = await POST(
      await multipart({ deviceId: DEVICE, format: 'zk_attlog', file: log('1234567890') }),
    );
    expect(refused.status).toBe(303);
    expect(refused.headers.get('location')).toBe(
      '/attendance/imports?error=The%20file%20is%20empty.',
    );
  });
});
