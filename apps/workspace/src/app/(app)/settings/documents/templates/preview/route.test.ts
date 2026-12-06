import {
  DEFAULT_QUOTATION_TEMPLATE_BLOCKS,
  DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
} from '@bos/contracts';
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const session = vi.hoisted(() => ({ accessToken: 't', orgKind: 'staff', roles: ['founder'] }));
const bff = vi.hoisted(() => ({ isSameOrigin: vi.fn(), routeSession: vi.fn() }));
vi.mock('@/lib/bff', () => ({
  ...bff,
  forbiddenOrigin: () => Response.json({ error: { message: 'origin' } }, { status: 403 }),
  jsonResponse: (body: unknown, status = 200) => Response.json(body, { status }),
}));
const apiFetch = vi.fn<(session: unknown, path: string, init?: RequestInit) => Promise<Response>>();
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  apiFetch: (s: unknown, path: string, init?: RequestInit) => apiFetch(s, path, init),
}));

const { POST } = await import('./route');

const body = {
  documentType: 'quotation',
  contractType: null,
  layout: 'banded',
  blocks: DEFAULT_QUOTATION_TEMPLATE_BLOCKS,
  signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
};
const req = (payload: unknown = body) =>
  new Request('https://workspace.test/settings/documents/templates/preview', {
    method: 'POST',
    headers: { origin: 'https://workspace.test', 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
const apiError = (status: number, error: unknown) =>
  Promise.resolve(Response.json({ error }, { status }));

beforeEach(() => {
  vi.clearAllMocks();
  bff.isSameOrigin.mockReturnValue(true);
  bff.routeSession.mockResolvedValue(session);
});

it('returns the PDF bytes from the API', async () => {
  const pdf = new TextEncoder().encode('%PDF-1.7');
  apiFetch.mockResolvedValue(new Response(pdf, { status: 200 }));
  const res = await POST(req());
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('application/pdf');
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(pdf);
  const [s, path, init] = apiFetch.mock.calls[0]!;
  expect(s).toBe(session);
  expect(path).toBe('/v1/document-templates/preview');
  expect(init?.method).toBe('POST');
  expect(JSON.parse(init?.body as string)).toEqual(body);
});

it('turns unknown_merge_field into a readable 400', async () => {
  apiFetch.mockImplementation(() =>
    apiError(400, { code: 'unknown_merge_field', message: 'x', details: { fields: 'a.b,c' } }),
  );
  const res = await POST(req());
  expect(res.status).toBe(400);
  expect(await res.json()).toEqual({
    error: { message: 'These fields do not exist: {{a.b}}, {{c}}.' },
  });

  const bad = await POST(req({ documentType: 'quotation' }));
  expect(bad.status).toBe(400);
  expect(await bad.json()).toEqual({ error: { message: 'The template could not be read.' } });
});

it('refuses another origin and maps 503', async () => {
  bff.isSameOrigin.mockReturnValue(false);
  const refused = await POST(req());
  expect(refused.status).toBe(403);
  expect(apiFetch).not.toHaveBeenCalled();

  bff.isSameOrigin.mockReturnValue(true);
  apiFetch.mockImplementation(() =>
    apiError(503, { code: 'template_preview_unavailable', message: 'x' }),
  );
  const unavailable = await POST(req());
  expect(unavailable.status).toBe(503);
  expect(await unavailable.json()).toEqual({
    error: {
      message: 'The preview is not available right now. Save the draft and try again later.',
    },
  });

  apiFetch.mockRejectedValue(new Error('down'));
  expect((await POST(req())).status).toBe(502);
});
