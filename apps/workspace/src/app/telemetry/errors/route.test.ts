import { beforeEach, describe, expect, it, vi } from 'vitest';

// Same module ids the route imports, so these mocks replace the real session and API
// client (which need Valkey and a running API).
vi.mock('@/lib/session', () => ({ getSession: vi.fn() }));
vi.mock('@/lib/api', () => ({ apiFetch: vi.fn() }));

import { apiFetch } from '@/lib/api';
import { getSession } from '@/lib/session';
import { SessionUnavailableError } from '@/lib/session-unavailable';

import { POST } from './route';

const session = { id: 's1', accessToken: 'token' };
const good = {
  correlationId: '2b1f6c1e-4b8a-4d0e-9f0a-3c2d1e0f9a8b',
  digest: '1234567890',
  route: '/invoices',
};

const getSessionMock = vi.mocked(getSession);
const apiFetchMock = vi.mocked(apiFetch);

function post(body: BodyInit, headers: Record<string, string> = {}): Request {
  return new Request('https://app.localhost/telemetry/errors', { method: 'POST', body, headers });
}

beforeEach(() => {
  vi.resetAllMocks();
  getSessionMock.mockResolvedValue(session as never);
  apiFetchMock.mockResolvedValue(new Response(null, { status: 202 }));
});

describe('POST /telemetry/errors', () => {
  it('reads the session without sliding it', async () => {
    await POST(post(JSON.stringify(good)));
    expect(getSessionMock).toHaveBeenCalledWith({ slide: false });
  });

  it('returns 401 without a session and does not forward', async () => {
    getSessionMock.mockResolvedValue(null);
    const res = await POST(post(JSON.stringify(good)));
    expect(res.status).toBe(401);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it('returns 503 when the session store cannot answer', async () => {
    getSessionMock.mockRejectedValue(new SessionUnavailableError());
    const res = await POST(post(JSON.stringify(good)));
    expect(res.status).toBe(503);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it('returns 413 above 1024 bytes, with or without Content-Length', async () => {
    const declared = await POST(post(JSON.stringify(good), { 'content-length': '1025' }));
    expect(declared.status).toBe(413);
    expect(apiFetchMock).not.toHaveBeenCalled();

    const oversized = post('x'.repeat(1100));
    expect(oversized.headers.get('content-length')).toBeNull();
    const actual = await POST(oversized);
    expect(actual.status).toBe(413);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it('returns 400 for a report with a query string or an extra field', async () => {
    const query = await POST(post(JSON.stringify({ ...good, route: '/a?b=c' })));
    const extra = await POST(post(JSON.stringify({ ...good, message: 'x' })));
    expect(query.status).toBe(400);
    expect(extra.status).toBe(400);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it('forwards the validated report to the API and answers 202', async () => {
    const res = await POST(post(JSON.stringify(good)));
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ accepted: true });
    expect(apiFetchMock).toHaveBeenCalledExactlyOnceWith(session, '/v1/telemetry/errors', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(good),
    });
  });

  it('returns 502 when the API rejects the report or cannot be reached', async () => {
    apiFetchMock.mockResolvedValue(new Response(null, { status: 500 }));
    const rejected = await POST(post(JSON.stringify(good)));
    expect(rejected.status).toBe(502);
    expect(await rejected.json()).toEqual({ error: 'upstream_rejected' });

    apiFetchMock.mockRejectedValue(new Error('ECONNREFUSED'));
    const unavailable = await POST(post(JSON.stringify(good)));
    expect(unavailable.status).toBe(502);
    expect(await unavailable.json()).toEqual({ error: 'upstream_unavailable' });
  });
});
