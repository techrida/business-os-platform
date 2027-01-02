import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  getSession: vi.fn(),
  apiFetch: vi.fn(),
  isSameOrigin: vi.fn(),
  forbiddenOrigin: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/session', () => ({ getSession: m.getSession }));
vi.mock('@/lib/api', () => ({ apiFetch: m.apiFetch }));
vi.mock('@/lib/bff', () => ({
  isSameOrigin: m.isSameOrigin,
  forbiddenOrigin: m.forbiddenOrigin,
}));

import { GET, PATCH } from './route';

const session = { accessToken: 'token' };

function patchReq(body: unknown, origin = 'https://app.test') {
  return new Request('https://app.test/api/me/telemetry', {
    method: 'PATCH',
    headers: { origin, 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  m.getSession.mockReset().mockResolvedValue(session);
  m.apiFetch.mockReset().mockResolvedValue(Response.json({ optIn: false }));
  m.isSameOrigin.mockReset().mockImplementation((req: Request) => req.headers.get('origin') === 'https://app.test');
  m.forbiddenOrigin.mockReset().mockImplementation(() => Response.json({ error: { message: 'bad origin' } }, { status: 403 }));
});

describe('workspace /api/me/telemetry', () => {
  it('requires a same-origin Origin on PATCH before reading the session or API', async () => {
    expect((await PATCH(patchReq({ optIn: false }, 'https://evil.test'))).status).toBe(403);
    expect(m.getSession).not.toHaveBeenCalled();
    expect(m.apiFetch).not.toHaveBeenCalled();
  });

  it('forwards a valid PATCH and rejects malformed or invalid bodies', async () => {
    const ok = await PATCH(patchReq({ optIn: false }));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(m.apiFetch).toHaveBeenCalledWith(session, '/v1/me/telemetry', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ optIn: false }),
    });

    expect((await PATCH(patchReq('{'))).status).toBe(400);
    expect((await PATCH(patchReq({ optIn: 'nope' }))).status).toBe(400);
  });

  it('forwards GET and answers 401 without a session', async () => {
    const ok = await GET();
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ optIn: false });
    m.getSession.mockResolvedValueOnce(null);
    expect((await GET()).status).toBe(401);
  });
});
