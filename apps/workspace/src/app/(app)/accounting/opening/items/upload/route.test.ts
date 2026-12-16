import { PARTY_IMPORT_MAX_BYTES } from '@bos/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
const getSession = vi.fn<() => Promise<Session | null>>();
vi.mock('@/lib/session', () => ({ getSession: () => getSession() }));
vi.mock('@/lib/env', () => ({
  getEnv: () => ({ WORKSPACE_PUBLIC_URL: 'https://app.test', API_INTERNAL_URL: 'http://api.test' }),
}));
const previewOpeningItems =
  vi.fn<(session: Session, fileName: string, bytes: ArrayBuffer) => Promise<{ id: string }>>();
vi.mock('@/lib/api-gl-opening', () => ({
  previewOpeningItems: (...args: Parameters<typeof previewOpeningItems>) =>
    previewOpeningItems(...args),
}));

const { POST } = await import('./route');
const ORIGIN = 'https://app.test';
const BATCH = '33333333-3333-4333-8333-333333333333';
const staff: Session = {
  id: 'A'.repeat(43),
  sub: 'u1',
  orgId: 'o1',
  orgKind: 'staff',
  roles: ['finance'],
  accessToken: 'eyJ.secret.sig',
  accessExp: 2_000_000_000,
  createdAt: 1,
  lastSeenAt: 1,
};

async function multipart(file: File | null): Promise<Request> {
  const form = new FormData();
  if (file) form.set('file', file);
  const encoded = new Request(`${ORIGIN}/accounting/opening/items/upload`, {
    method: 'POST',
    body: form,
  });
  const body = new Uint8Array(await encoded.arrayBuffer());
  return new Request(`${ORIGIN}/accounting/opening/items/upload`, {
    method: 'POST',
    body,
    headers: {
      origin: ORIGIN,
      'content-type': encoded.headers.get('content-type') ?? '',
      'content-length': String(body.byteLength),
    },
  });
}

const location = (response: Response) =>
  decodeURIComponent((response.headers.get('location') ?? '').replaceAll('+', ' '));

beforeEach(() => {
  vi.clearAllMocks();
  getSession.mockResolvedValue(staff);
  previewOpeningItems.mockResolvedValue({ id: BATCH });
});

describe('POST /accounting/opening/items/upload', () => {
  it('sends the file bytes and redirects to its preview', async () => {
    const response = await POST(
      await multipart(new File(['side,party_code\n'], 'opening.csv', { type: 'text/csv' })),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`/accounting/opening?import=${BATCH}`);
    const [, fileName, bytes] = previewOpeningItems.mock.calls[0]!;
    expect([fileName, new TextDecoder().decode(bytes)]).toEqual([
      'opening.csv',
      'side,party_code\n',
    ]);
  });

  it('returns the size and missing-file messages to the page', async () => {
    const noFile = await POST(await multipart(null));
    expect(noFile.status).toBe(303);
    expect(location(noFile)).toContain('Choose a CSV file to upload.');
    const large = new File([new Uint8Array(PARTY_IMPORT_MAX_BYTES + 1)], 'large.csv', {
      type: 'text/csv',
    });
    expect(location(await POST(await multipart(large)))).toContain('larger than 2 MB');
    expect(previewOpeningItems).not.toHaveBeenCalled();
  });
});
