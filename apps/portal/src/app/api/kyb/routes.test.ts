import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stubPortalEnv } from '@/lib/billing-test-support';
import type { Session } from '@/lib/session';
import { SessionUnavailableError } from '@/lib/session-unavailable';

vi.mock('server-only', () => ({}));
const getSession = vi.fn<() => Promise<Session | null>>();
vi.mock('@/lib/session', () => ({ getSession: () => getSession() }));

const { GET: getKyb } = await import('./route');
const { POST: uploadKyb } = await import('./documents/route');
const { GET: downloadKyb } = await import('./documents/[documentId]/file/route');

const DOC = '0f8fad5b-d9cb-469f-a165-70867728950e';
const VERSION = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const ORIGIN = 'https://app.test';
const fetchMock = vi.fn<typeof fetch>();

function sessionFor(roles: string[], orgKind: Session['orgKind'] = 'customer'): Session {
  return {
    id: 'A'.repeat(43),
    sub: 'user-1',
    orgId: '00000000-0000-4000-8000-000000000002',
    orgKind,
    partyId: '00000000-0000-4000-8000-0000000000aa',
    roles,
    accessToken: 'eyJ.secret-access-token.sig',
    accessExp: 2_000_000_000,
    createdAt: 1_700_000_000,
    lastSeenAt: 1_700_000_000,
  };
}

const jsonReply = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const view = {
  status: 'submitted',
  checklist: [
    {
      key: 'registration_certificate',
      required: true,
      status: 'provided',
      documentId: DOC,
      expiresOn: null,
      rejectionReason: null,
    },
  ],
  documents: [
    {
      documentId: DOC,
      documentVersionId: VERSION,
      docType: 'registration_certificate',
      filename: 'certificate.pdf',
      uploadedAt: '2026-12-29T08:00:00.000Z',
      status: 'clean',
      reviewStatus: 'provided',
      rejectionReason: null,
    },
  ],
  decisionNote: null,
};

const uploaded = {
  documentId: DOC,
  versionId: VERSION,
  docType: 'registration_certificate',
  filename: 'certificate.pdf',
  uploadedAt: '2026-12-29T08:00:00.000Z',
  status: 'quarantined',
  caseStatus: 'submitted',
  resetForReverification: true,
};

function uploadRequest(
  over: {
    origin?: string | null;
    docType?: string;
    headers?: Record<string, string>;
    body?: string | null;
  } = {},
): Request {
  const url = `${ORIGIN}/api/kyb/documents?docType=${encodeURIComponent(over.docType ?? 'registration_certificate')}`;
  const headers: Record<string, string> = {
    'content-type': 'application/pdf',
    'content-length': '8',
    'x-file-name': encodeURIComponent('certificate.pdf'),
    ...(over.origin === null ? {} : { origin: over.origin ?? ORIGIN }),
    ...over.headers,
  };
  return new Request(url, {
    method: 'POST',
    headers,
    body: over.body === null ? null : (over.body ?? '%PDF-1.7'),
  });
}

function lastApiCall(n = 0) {
  const [url, init] = fetchMock.mock.calls[n] ?? [];
  const requestInit = init ?? {};
  return {
    url: url instanceof Request ? url.url : typeof url === 'string' ? url : String(url),
    init: requestInit,
    headers: new Headers(requestInit.headers),
  };
}

beforeEach(() => {
  stubPortalEnv();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  getSession.mockReset();
  getSession.mockResolvedValue(sessionFor(['customer_admin']));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('GET /api/kyb', () => {
  it('returns the company KYB view for a customer admin', async () => {
    fetchMock.mockResolvedValueOnce(jsonReply(view));
    const res = await getKyb();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual(view);
    expect(lastApiCall().url).toBe('http://api:3001/v1/portal/kyb');
  });

  it('answers 403 for a customer user and 401 without a session', async () => {
    getSession.mockResolvedValueOnce(sessionFor(['customer_user']));
    expect((await getKyb()).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
    getSession.mockResolvedValueOnce(null);
    expect((await getKyb()).status).toBe(401);
  });
});

describe('POST /api/kyb/documents', () => {
  it('streams the file to the API and hides the version id from the browser', async () => {
    fetchMock.mockResolvedValueOnce(jsonReply(uploaded, 201));
    const res = await uploadKyb(uploadRequest());
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const answer = (await res.json()) as Record<string, unknown>;
    expect(answer).toEqual({
      documentId: DOC,
      docType: 'registration_certificate',
      filename: 'certificate.pdf',
      status: 'quarantined',
      caseStatus: 'submitted',
      resetForReverification: true,
    });
    expect(JSON.stringify(answer)).not.toContain(VERSION);

    const call = lastApiCall();
    expect(call.url).toBe(
      'http://api:3001/v1/portal/kyb/documents?docType=registration_certificate',
    );
    expect(call.headers.get('authorization')).toBe('Bearer eyJ.secret-access-token.sig');
    expect(call.headers.get('x-file-name')).toBe(encodeURIComponent('certificate.pdf'));
    expect(call.headers.get('content-length')).toBe('8');
    expect(call.init.body).toBeInstanceOf(ReadableStream);
  });

  it('refuses a missing or foreign Origin before reading the session or calling the API', async () => {
    for (const origin of [null, 'https://evil.test', 'null']) {
      expect((await uploadKyb(uploadRequest({ origin }))).status).toBe(403);
    }
    expect(getSession).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers a session outage as retryable 503, and 401/403 for the wrong caller', async () => {
    getSession.mockRejectedValueOnce(new SessionUnavailableError());
    const down = await uploadKyb(uploadRequest());
    expect(down.status).toBe(503);
    expect(down.headers.get('retry-after')).toBe('1');
    expect(fetchMock).not.toHaveBeenCalled();

    getSession.mockResolvedValueOnce(null);
    expect((await uploadKyb(uploadRequest())).status).toBe(401);
    getSession.mockResolvedValueOnce(sessionFor([], 'vendor'));
    expect((await uploadKyb(uploadRequest())).status).toBe(403);
    getSession.mockResolvedValueOnce(sessionFor(['customer_user']));
    expect((await uploadKyb(uploadRequest())).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('validates doc type, file name, type and size before calling the API', async () => {
    const cases: [Request, number][] = [
      [uploadRequest({ docType: 'pan_certificate' }), 400],
      [uploadRequest({ headers: { 'x-file-name': '%E0%A4%A' } }), 400],
      [uploadRequest({ headers: { 'content-length': '' } }), 411],
      [uploadRequest({ headers: { 'content-type': 'text/html' } }), 422],
      [uploadRequest({ headers: { 'content-length': '0' } }), 422],
      [uploadRequest({ headers: { 'x-file-name': encodeURIComponent('../etc/passwd') } }), 422],
      [uploadRequest({ body: null, headers: { 'content-length': '8' } }), 422],
    ];
    for (const [req, status] of cases) expect((await uploadKyb(req)).status).toBe(status);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('maps API refusals to its own words', async () => {
    const cases: [number, number][] = [
      [409, 409],
      [413, 413],
      [415, 415],
      [422, 422],
      [500, 502],
    ];
    for (const [apiStatus, ours] of cases) {
      fetchMock.mockReset();
      fetchMock.mockResolvedValueOnce(
        jsonReply({ error: { code: 'x', message: 'internal-detail' } }, apiStatus),
      );
      const res = await uploadKyb(uploadRequest());
      expect(res.status).toBe(ours);
      expect(await res.text()).not.toContain('internal-detail');
    }
  });
});

describe('GET /api/kyb/documents/:documentId/file', () => {
  const ctx = (documentId = DOC) => ({ params: Promise.resolve({ documentId }) });
  const req = () => new Request(`${ORIGIN}/api/kyb/documents/${DOC}/file`);

  it('streams the API file with its safe headers', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response('%PDF-1.4', {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': 'attachment; filename="certificate.pdf"',
          'content-length': '8',
          'content-security-policy': "default-src 'none'; sandbox",
        },
      }),
    );
    const res = await downloadKyb(req(), ctx());
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toContain('attachment');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await res.text()).toBe('%PDF-1.4');
    expect(lastApiCall().url).toBe(`http://api:3001/v1/portal/kyb/documents/${DOC}/file`);
  });

  it('hides every refusal as not found, and refuses non-admins and malformed ids', async () => {
    getSession.mockResolvedValueOnce(sessionFor(['customer_user']));
    expect((await downloadKyb(req(), ctx())).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();

    getSession.mockResolvedValueOnce(sessionFor(['customer_admin']));
    expect((await downloadKyb(req(), ctx('not-a-uuid'))).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(jsonReply({ error: { code: 'not_found' } }, 404));
    expect((await downloadKyb(req(), ctx())).status).toBe(404);
    fetchMock.mockResolvedValueOnce(jsonReply({ error: { code: 'forbidden' } }, 403));
    expect((await downloadKyb(req(), ctx())).status).toBe(404);
    fetchMock.mockResolvedValueOnce(jsonReply({ error: { code: 'x' } }, 503));
    const busy = await downloadKyb(req(), ctx());
    expect(busy.status).toBe(503);
    expect(busy.headers.get('retry-after')).toBe('1');
  });
});
