// Route Handler tests of GET /api/me/payslips/:id/document (P7 unit F31; test W2).
// Run with: pnpm --filter @bos/workspace exec vitest run 'src/app/api/me/payslips/[id]/document/route.test.ts'
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  routeSession: vi.fn(),
  peekSession: vi.fn(),
  apiFetch: vi.fn(),
}));
vi.mock('@/lib/session', () => ({
  peekSession: mocks.peekSession,
  getSession: vi.fn(),
}));
vi.mock('@/lib/bff', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/bff')>()),
  routeSession: mocks.routeSession,
}));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  apiFetch: mocks.apiFetch,
}));

const { stepUpLoginUrl } = await import('@/lib/step-up');
const { GET } = await import('./route');

const ID = '11111111-1111-4111-8111-111111111111';
const session = { id: 'session-1', accessToken: 'access-token', orgKind: 'staff' };
const call = (id: string) =>
  GET(new Request(`https://app.test/api/me/payslips/${id}/document`), {
    params: Promise.resolve({ id }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.routeSession.mockResolvedValue(session);
  mocks.peekSession.mockResolvedValue({ idToken: 'fresh.id.token' });
});

describe('GET /api/me/payslips/:id/document (F31)', () => {
  it('W2 forwards the ID token and sends the browser to sign in again when asked', async () => {
    const bad = await call('x');
    expect(bad.status).toBe(400);
    expect(mocks.apiFetch).not.toHaveBeenCalled();

    mocks.apiFetch.mockResolvedValueOnce(
      Response.json(
        {
          error: {
            code: 'step_up_required',
            message: 'Sign in again to approve this step',
            correlationId: 'c-1',
          },
        },
        { status: 401 },
      ),
    );
    const step = await call(ID);
    expect(step.status).toBe(303);
    expect(step.headers.get('location')).toBe(stepUpLoginUrl(`/api/me/payslips/${ID}/document`));
    expect(mocks.apiFetch).toHaveBeenLastCalledWith(
      session,
      `/v1/me/payslips/${ID}/document`,
      expect.objectContaining({
        method: 'GET',
        headers: { 'x-bos-id-token': 'fresh.id.token' },
      }),
    );

    mocks.apiFetch.mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'application/pdf', 'content-length': '3' },
      }),
    );
    const ok = await call(ID);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('private, no-store');
    expect(ok.headers.get('content-type')).toBe('application/pdf');
    expect(ok.headers.get('content-disposition')).toBe('inline; filename="payslip.pdf"');
    expect(ok.headers.get('content-length')).toBe('3');
    expect(new Uint8Array(await ok.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocks.peekSession.mockRejectedValueOnce(new Error('token secret must not be logged'));
    mocks.apiFetch.mockResolvedValueOnce(
      new Response(new Uint8Array([4]), {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      }),
    );
    const noToken = await call(ID);
    expect(noToken.status).toBe(200);
    const lastInit = mocks.apiFetch.mock.calls.at(-1)![2] as RequestInit;
    expect(lastInit.headers).toEqual({});
    const logged = warn.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
    expect(logged).toContain('payslip.id_token_read_failed');
    expect(logged).not.toContain('secret');
    warn.mockRestore();
  });
});
