import { IMAGE_MAX_BYTES, type ImageOwnerType } from '@bos/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));
const getSession = vi.fn<() => Promise<Session | null>>();
vi.mock('@/lib/session', () => ({ getSession: () => getSession() }));
vi.mock('@/lib/env', () => ({
  getEnv: () => ({ PORTAL_PUBLIC_URL: 'https://app.test', API_INTERNAL_URL: 'http://api.test' }),
}));

// The caller's own app user id comes from `/v1/me`; the portal session does not hold it.
const getMe = vi.fn<(s: Pick<Session, 'accessToken'>) => Promise<{ id?: string | null }>>();
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  getMe: (s: Pick<Session, 'accessToken'>) => getMe(s),
}));

type Upload = { bytes: Uint8Array | ArrayBuffer; name: string; mime: string };
// The real ImageError class stays; only the API calls are scripted.
const uploadImage =
  vi.fn<
    (s: Session, t: ImageOwnerType, id: string, f: Upload) => Promise<{ documentId: string }>
  >();
const removeImage = vi.fn<(s: Session, t: ImageOwnerType, id: string) => Promise<void>>();
vi.mock('@/lib/api-images', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-images')>()),
  uploadImage: (s: Session, t: ImageOwnerType, id: string, f: Upload) => uploadImage(s, t, id, f),
  removeImage: (s: Session, t: ImageOwnerType, id: string) => removeImage(s, t, id),
}));

const { POST, DELETE } = await import('./route');
const { ImageError } = await import('@/lib/api-images');

const ORIGIN = 'https://app.test';
const OWNER = '44444444-4444-4444-8444-444444444444';
const DOC = '22222222-2222-4222-8222-222222222222';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const TOO_LARGE = 'The picture is too large. Use one up to 512 KB.';
const WRONG_TYPE = 'Only PNG, JPEG or WebP pictures can be used.';

const customer: Session = {
  id: 'A'.repeat(43),
  sub: 'u1',
  orgId: 'o1',
  orgKind: 'customer',
  partyId: '55555555-5555-4555-8555-555555555555',
  roles: ['customer_admin'],
  accessToken: 'eyJ.secret-token.sig',
  accessExp: 2_000_000_000,
  createdAt: 1,
  lastSeenAt: 1,
};

const ctx = (key: string = 'user_avatar', ownerId = OWNER) => ({
  params: Promise.resolve({ key, ownerId }),
});
const url = (key = 'user_avatar', ownerId = OWNER) => `${ORIGIN}/api/images/${key}/${ownerId}`;

/** A browser-shaped multipart POST: FormData serialised, with its boundary and an honest Content-Length. */
async function multipart(
  file: File | string | null,
  opts: { origin?: string | null; length?: number } = {},
): Promise<Request> {
  const form = new FormData();
  if (file !== null) form.set('file', file);
  const encoded = new Request(url(), { method: 'POST', body: form });
  const body = new Uint8Array(await encoded.arrayBuffer());
  const headers: Record<string, string> = {
    'content-type': encoded.headers.get('content-type') ?? '',
    'content-length': String(opts.length ?? body.byteLength),
  };
  if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
  return new Request(url(), { method: 'POST', headers, body });
}

const png = (bytes: Uint8Array = PNG, type = 'image/png', name = 'me.png') =>
  new File([bytes as Uint8Array<ArrayBuffer>], name, { type });

const message = async (res: Response) =>
  ((await res.json()) as { error: { message: string } }).error.message;

beforeEach(() => {
  getSession.mockReset();
  getSession.mockResolvedValue(customer);
  getMe.mockReset();
  getMe.mockResolvedValue({ id: OWNER });
  uploadImage.mockReset();
  uploadImage.mockResolvedValue({ documentId: DOC });
  removeImage.mockReset();
  removeImage.mockResolvedValue(undefined);
});

describe('origin and session', () => {
  it('refuses cross-origin and origin-less POST and DELETE before the session or the API', async () => {
    for (const origin of ['https://evil.test', 'http://app.test', null]) {
      const post = await POST(await multipart(png(), { origin }), ctx());
      expect(post.status).toBe(403);
      expect(post.headers.get('cache-control')).toBe('no-store');
      const del = await DELETE(
        new Request(url(), { method: 'DELETE', ...(origin ? { headers: { origin } } : {}) }),
        ctx(),
      );
      expect(del.status).toBe(403);
    }
    expect(getSession).not.toHaveBeenCalled();
    expect(uploadImage).not.toHaveBeenCalled();
    expect(removeImage).not.toHaveBeenCalled();
  });

  it('answers 401 without a session', async () => {
    getSession.mockResolvedValueOnce(null);
    expect((await POST(await multipart(png()), ctx())).status).toBe(401);
    expect(uploadImage).not.toHaveBeenCalled();
  });
});

describe('own picture only', () => {
  const del = (key = 'user_avatar', ownerId = OWNER) =>
    DELETE(
      new Request(url(key, ownerId), { method: 'DELETE', headers: { origin: ORIGIN } }),
      ctx(key, ownerId),
    );

  it('refuses every owner type but user_avatar with 404, before asking who the caller is', async () => {
    for (const key of [
      'entity_logo',
      'customer_logo',
      'vendor_logo',
      'document',
      'USER_AVATAR',
      '..',
    ]) {
      expect((await POST(await multipart(png()), ctx(key))).status).toBe(404);
      expect((await del(key)).status).toBe(404);
    }
    expect(getMe).not.toHaveBeenCalled();
    expect(uploadImage).not.toHaveBeenCalled();
    expect(removeImage).not.toHaveBeenCalled();
  });

  it('answers 400 for an owner id that is not a UUID', async () => {
    for (const id of ['../x', 'me', `${OWNER}0`]) {
      expect((await POST(await multipart(png()), ctx('user_avatar', id))).status).toBe(400);
    }
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it("refuses another user's picture with 404, for a customer and a vendor alike", async () => {
    const other = '66666666-6666-4666-8666-666666666666';
    expect((await POST(await multipart(png()), ctx('user_avatar', other))).status).toBe(404);
    getSession.mockResolvedValue({ ...customer, orgKind: 'vendor', roles: ['vendor_user'] });
    expect((await del('user_avatar', other)).status).toBe(404);
    expect(getMe).toHaveBeenCalledTimes(2);
    expect(uploadImage).not.toHaveBeenCalled();
    expect(removeImage).not.toHaveBeenCalled();
  });

  it("refuses when /v1/me does not know the caller's own id", async () => {
    getMe.mockResolvedValueOnce({ id: null }).mockResolvedValueOnce({});
    expect((await POST(await multipart(png()), ctx())).status).toBe(404);
    expect((await del()).status).toBe(404);
    expect(uploadImage).not.toHaveBeenCalled();
    expect(removeImage).not.toHaveBeenCalled();
  });

  it('matches the own id whatever its letter case', async () => {
    getMe.mockResolvedValueOnce({ id: OWNER.toUpperCase() });
    expect((await POST(await multipart(png()), ctx('user_avatar', OWNER))).status).toBe(200);
    expect(uploadImage.mock.calls[0]?.[2]).toBe(OWNER);
  });

  it('answers like any API failure when /v1/me fails, and calls no picture route', async () => {
    getMe.mockRejectedValueOnce(new ApiError(503, 'down'));
    expect((await del()).status).toBe(502);
    expect(removeImage).not.toHaveBeenCalled();
  });
});

describe('POST upload', () => {
  it('uploads a PNG and answers { documentId }', async () => {
    const res = await POST(await multipart(png()), ctx());
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ documentId: DOC });
    expect(uploadImage).toHaveBeenCalledTimes(1);
    const [session, ownerType, ownerId, file] = uploadImage.mock.calls[0]!;
    expect(session).toBe(customer);
    expect(ownerType).toBe('user_avatar');
    expect(ownerId).toBe(OWNER);
    expect(file.name).toBe('me.png');
    expect(file.mime).toBe('image/png');
    expect(new Uint8Array(file.bytes)).toEqual(PNG);
  });

  it('refuses a body that is not multipart', async () => {
    const res = await POST(
      new Request(url(), {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'image/png', 'content-length': '4' },
        body: PNG,
      }),
      ctx(),
    );
    expect(res.status).toBe(415);
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it('refuses a wrong type before any API call, with the same words as the API refusal', async () => {
    for (const file of [
      png(PNG, 'image/svg+xml', 'logo.svg'),
      png(PNG, 'image/gif', 'logo.gif'),
      png(PNG, '', 'logo.png'),
    ]) {
      const res = await POST(await multipart(file), ctx());
      expect(res.status).toBe(415);
      expect(await message(res)).toBe(WRONG_TYPE);
    }
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it('refuses an oversized picture before any API call: file, announced body and lying body', async () => {
    const over = await POST(await multipart(png(new Uint8Array(IMAGE_MAX_BYTES + 1))), ctx());
    expect(over.status).toBe(413);
    expect(await message(over)).toBe(TOO_LARGE);

    const announced = await POST(
      await multipart(png(), { length: IMAGE_MAX_BYTES + 100_000 }),
      ctx(),
    );
    expect(announced.status).toBe(413);

    const lying = await POST(
      await multipart(png(new Uint8Array(IMAGE_MAX_BYTES + 100_000)), { length: 100 }),
      ctx(),
    );
    expect(lying.status).toBe(413);
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it('accepts a picture of exactly the limit', async () => {
    const res = await POST(await multipart(png(new Uint8Array(IMAGE_MAX_BYTES))), ctx());
    expect(res.status).toBe(200);
  });

  it('refuses a missing, text or empty file field, and a missing length', async () => {
    expect((await POST(await multipart(null), ctx())).status).toBe(400);
    expect((await POST(await multipart('not a file'), ctx())).status).toBe(400);
    expect((await POST(await multipart(png(new Uint8Array())), ctx())).status).toBe(400);

    const unannounced = await multipart(png());
    const headers = new Headers(unannounced.headers);
    headers.delete('content-length');
    const res = await POST(
      new Request(url(), { method: 'POST', headers, body: await unannounced.arrayBuffer() }),
      ctx(),
    );
    expect(res.status).toBe(411);
    expect(uploadImage).not.toHaveBeenCalled();
  });

  it("passes an ImageError's code on, so the browser sees profile_locked", async () => {
    const words = 'Your organisation does not let people change their name or picture.';
    uploadImage.mockRejectedValueOnce(new ImageError(403, words, 'profile_locked'));
    const res = await POST(await multipart(png()), ctx());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: { code: 'profile_locked', message: words } });
  });

  it("shows an ImageError's own status and words, and maps other failures like its neighbours", async () => {
    uploadImage.mockRejectedValueOnce(
      new ImageError(403, 'You do not have permission to change this picture.'),
    );
    const denied = await POST(await multipart(png()), ctx());
    expect(denied.status).toBe(403);
    expect(await message(denied)).toBe('You do not have permission to change this picture.');

    uploadImage.mockRejectedValueOnce(new ImageError(413, TOO_LARGE));
    expect((await POST(await multipart(png()), ctx())).status).toBe(413);

    uploadImage.mockRejectedValueOnce(new ApiError(401, 'failed with 401'));
    expect((await POST(await multipart(png()), ctx())).status).toBe(401);
    uploadImage.mockRejectedValueOnce(new ApiError(500, 'pg: internal detail'));
    const down = await POST(await multipart(png()), ctx());
    expect(down.status).toBe(502);
    expect(await down.text()).not.toContain('pg:');
  });
});

describe('DELETE remove', () => {
  const del = (key = 'user_avatar') =>
    DELETE(new Request(url(key), { method: 'DELETE', headers: { origin: ORIGIN } }), ctx(key));

  it('removes the current picture and answers 204 no-store', async () => {
    const res = await del();
    expect(res.status).toBe(204);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(removeImage).toHaveBeenCalledWith(customer, 'user_avatar', OWNER);
  });

  it('maps ImageError and API failures', async () => {
    removeImage.mockRejectedValueOnce(
      new ImageError(
        409,
        'This picture was changed at the same time. Reload the page and try again.',
      ),
    );
    const conflict = await del();
    expect(conflict.status).toBe(409);
    expect(await message(conflict)).toContain('Reload');
    removeImage.mockRejectedValueOnce(new ApiError(503, 'down'));
    expect((await del()).status).toBe(502);
  });
});
