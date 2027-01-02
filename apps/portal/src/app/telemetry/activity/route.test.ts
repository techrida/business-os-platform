import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  env: {} as Record<string, string | undefined>,
  createActivityPost: vi.fn(),
  createActivityTransport: vi.fn(),
  readForDiagnostics: vi.fn(),
  getRedis: vi.fn(() => ({})),
  transport: { send: vi.fn() },
}));

vi.mock('server-only', () => ({}));
vi.mock('@/lib/env', () => ({ getEnv: () => m.env }));
vi.mock('@/lib/session', () => ({
  getRedis: () => m.getRedis(),
  readForDiagnostics: m.readForDiagnostics,
}));
vi.mock('@bos/bff-core', () => ({
  createActivityPost: m.createActivityPost,
  createActivityTransport: m.createActivityTransport,
}));

const BASE_ENV = {
  PORTAL_PUBLIC_URL: 'https://portal.test',
  DIAG_ACTIVITY_MODE: 'structured' as const,
  DIAG_ENV: 'prod',
  DIAG_BUILD_ID: 'v1',
};

function req(origin?: string) {
  return new Request('https://portal.test/telemetry/activity', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(origin === undefined ? {} : { origin }),
    },
    body: '{}',
  });
}

async function loadRoute() {
  vi.resetModules();
  return import('./route');
}

beforeEach(() => {
  m.env = {};
  m.createActivityPost.mockReset().mockReturnValue(async () => Response.json({ ok: true }));
  m.createActivityTransport.mockReset().mockReturnValue(m.transport);
  m.readForDiagnostics.mockReset();
  m.getRedis.mockReset().mockReturnValue({});
});

describe('portal /telemetry/activity route', () => {
  it('fails closed on partial mTLS configuration', async () => {
    m.env = {
      ...BASE_ENV,
      DIAG_INGEST_URL: 'https://api.internal/internal/activity/v1/batches',
      DIAG_MTLS_KEY_FILE: '/certs/key.pem',
    };
    const { POST } = await loadRoute();
    expect((await POST(req('https://portal.test'))).status).toBe(503);
    expect(m.createActivityTransport).not.toHaveBeenCalled();
  });

  it('caches the transport and passes the portal origin and surface', async () => {
    m.env = { ...BASE_ENV, DIAG_INGEST_URL: 'http://api.internal/internal/activity/v1/batches' };
    const { POST } = await loadRoute();
    expect((await POST(req('https://portal.test'))).status).toBe(200);
    expect((await POST(req('https://portal.test'))).status).toBe(200);
    expect(m.createActivityTransport).toHaveBeenCalledOnce();
    expect(m.createActivityPost.mock.calls[0]![0]).toMatchObject({
      surface: 'portal',
      expectedOrigin: 'https://portal.test',
    });
  });

  it('returns 503 transport_unavailable if mTLS cert files cannot be read', async () => {
    m.env = {
      ...BASE_ENV,
      DIAG_INGEST_URL: 'https://api.internal/internal/activity/v1/batches',
      DIAG_MTLS_CERT_FILE: '/certs/missing.pem',
      DIAG_MTLS_KEY_FILE: '/certs/key.pem',
      DIAG_MTLS_CA_FILE: '/certs/ca.pem',
    };
    m.createActivityTransport.mockImplementationOnce(() => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    });
    const { POST } = await loadRoute();
    const res = await POST(req('https://portal.test'));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'transport_unavailable' });
  });
});
