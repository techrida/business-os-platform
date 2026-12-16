// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

const seen = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), dismiss: vi.fn() },
  freshSignIn: vi.fn(),
}));
vi.mock('@/components/ui/toast', () => ({ toast: seen.toast }));
vi.mock('./me-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./me-client')>()),
  goToFreshSignIn: seen.freshSignIn,
}));

import type { SessionDto, SignInDto } from '@bos/contracts';

import { ProfileSessions } from './profile-sessions';

const CURRENT: SessionDto = {
  ref: 'a'.repeat(64),
  app: 'workspace',
  browser: 'Chrome 131',
  system: 'Windows',
  ip: '203.0.113.9',
  startedAt: '2026-12-14T12:00:00.000Z',
  lastSeenAt: '2026-12-15T00:00:00.000Z',
  current: true,
};
const OTHER: SessionDto = {
  ...CURRENT,
  ref: 'b'.repeat(64),
  app: 'portal',
  browser: 'Firefox 133',
  system: 'Linux',
  ip: null,
  current: false,
};
const SIGN_INS: SignInDto[] = [
  {
    at: '2026-12-15T00:00:00.000Z',
    app: 'workspace',
    browser: 'Chrome 131',
    system: 'Windows',
    ip: '203.0.113.9',
  },
  {
    at: '2026-12-14T12:00:00.000Z',
    app: 'portal',
    browser: 'Firefox 133',
    system: 'Linux',
    ip: null,
  },
];

type FetchMock = Mock<(url: string, init?: RequestInit) => Promise<Response>>;
let fetchMock: FetchMock;
let sessions: SessionDto[];
let revokeStatus = 204;
let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function settle() {
  await act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
}

function buttons(name: string, within: ParentNode = document): HTMLElement[] {
  return Array.from(within.querySelectorAll<HTMLElement>('button, a')).filter(
    (element) => (element.getAttribute('aria-label') ?? element.textContent?.trim()) === name,
  );
}

function button(name: string): HTMLElement {
  const found = buttons(name)[0];
  if (!found) throw new Error(`No button ${name}`);
  return found;
}

async function show() {
  mounted = await mountForm(<ProfileSessions />);
  await settle();
}

async function confirmAction(trigger: string, label: string) {
  await click(button(trigger));
  await settle();
  const dialog = document.querySelector('[role="dialog"]');
  const confirm = buttons(label, dialog ?? document).at(-1);
  if (!confirm) throw new Error(`No ${label} confirmation button`);
  await click(confirm);
  await settle();
}

beforeEach(() => {
  for (const fn of Object.values(seen.toast)) fn.mockReset();
  seen.freshSignIn.mockReset();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  sessions = [CURRENT, OTHER];
  revokeStatus = 204;
  fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (init?.method === 'POST' && url.startsWith('/api/me/sessions/')) {
      if (revokeStatus !== 204) {
        return Promise.resolve(
          json(revokeStatus, { error: { code: 'step_up_required', message: 'Sign in again.' } }),
        );
      }
      if (url.endsWith('/revoke-others')) {
        sessions = [CURRENT];
        return Promise.resolve(json(200, { revoked: 1 }));
      }
      sessions = sessions.filter((session) => session.ref !== OTHER.ref);
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (url === '/api/me/sessions') return Promise.resolve(json(200, sessions));
    if (url === '/api/me/sign-ins') return Promise.resolve(json(200, SIGN_INS));
    return Promise.resolve(new Response(null, { status: 404 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('ProfileSessions', () => {
  it('shows the current device, sessions and recent sign-ins', async () => {
    await show();
    expect(document.body.textContent).toContain('This device');
    expect(document.body.textContent).toContain('Browser');
    expect(document.body.textContent).toContain('Last seen');
    expect(document.body.textContent).toContain('Recent sign-ins');
    expect(document.body.textContent).toContain('Workspace');
    expect(buttons('Sign out')).toHaveLength(1);
    expect(buttons('Sign out all other sessions')).toHaveLength(1);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      '/api/me/sessions',
      '/api/me/sign-ins',
    ]);
    await act(() => Promise.resolve(window.dispatchEvent(new Event('focus'))));
    await settle();
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/me/sessions')).toHaveLength(2);
  });

  it('signs out one session, shows a toast and reloads the list', async () => {
    await show();
    await confirmAction('Sign out', 'Sign out');
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) => url === `/api/me/sessions/${OTHER.ref}/revoke` && init?.method === 'POST',
      ),
    ).toBe(true);
    expect(seen.toast.success).toHaveBeenCalledWith('Session signed out.');
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/me/sessions')).toHaveLength(2);
  });

  it('signs out all other sessions and reports the number', async () => {
    await show();
    await confirmAction('Sign out all other sessions', 'Sign out all');
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) => url === '/api/me/sessions/revoke-others' && init?.method === 'POST',
      ),
    ).toBe(true);
    expect(seen.toast.success).toHaveBeenCalledWith('1 other session signed out.');
  });

  it('shows the device-only message without an all-other action', async () => {
    sessions = [CURRENT];
    await show();
    expect(document.body.textContent).toContain('You are signed in on this device only.');
    expect(buttons('Sign out all other sessions')).toHaveLength(0);
  });

  it('starts a fresh sign-in when the API asks for step-up', async () => {
    revokeStatus = 401;
    await show();
    await confirmAction('Sign out', 'Sign out');
    expect(seen.freshSignIn).toHaveBeenCalledOnce();
  });
});
