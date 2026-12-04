import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SessionUnavailableError } from '@/lib/session-unavailable';

vi.mock('server-only', () => ({}));
const sessionStatus = vi.fn<() => Promise<'signed-in' | 'signed-out'>>();
const getSession = vi.fn();
vi.mock('@/lib/session', () => ({ sessionStatus: () => sessionStatus(), getSession }));

const { GET } = await import('./route');

beforeEach(() => {
  sessionStatus.mockReset();
  getSession.mockReset();
});

describe('GET /api/session (PROD-U40: the idle-tab session watch)', () => {
  it('answers 204 while signed in, from a status-only read that never slides or refreshes the session', async () => {
    sessionStatus.mockResolvedValue('signed-in');
    const res = await GET();
    expect(res.status).toBe(204);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(getSession).not.toHaveBeenCalled();
  });

  it('answers 401 once the session is gone (signed out by an admin, or ended)', async () => {
    sessionStatus.mockResolvedValue('signed-out');
    expect((await GET()).status).toBe(401);
  });

  it('answers 503 when the session store cannot be read, so the tab is not sent to sign-in', async () => {
    sessionStatus.mockRejectedValue(new SessionUnavailableError());
    expect((await GET()).status).toBe(503);
  });
});
