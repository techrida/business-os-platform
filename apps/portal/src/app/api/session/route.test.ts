import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';
import { SessionUnavailableError } from '@/lib/session-unavailable';

vi.mock('server-only', () => ({}));
const getSession = vi.fn<(options?: { slide?: boolean }) => Promise<Session | null>>();
vi.mock('@/lib/session', () => ({ getSession: (o?: { slide?: boolean }) => getSession(o) }));

const { GET } = await import('./route');

beforeEach(() => {
  getSession.mockReset();
});

describe('GET /api/session (PROD-U40: the idle-tab session watch)', () => {
  it('answers 204 while signed in, and does not slide the session (an open tab must not keep it alive)', async () => {
    getSession.mockResolvedValue({ orgKind: 'vendor' } as Session);
    const res = await GET();
    expect(res.status).toBe(204);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(getSession).toHaveBeenCalledWith({ slide: false });
  });

  it('answers 401 once the session is gone (signed out by an admin, or ended)', async () => {
    getSession.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
  });

  it('answers 503 when the session store cannot be read, so the tab is not sent to sign-in', async () => {
    getSession.mockRejectedValue(new SessionUnavailableError());
    expect((await GET()).status).toBe(503);
  });
});
