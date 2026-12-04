// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { click, fill, mountForm } from '@/test/form-interactions';

const seen = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), dismiss: vi.fn() },
  freshSignIn: vi.fn(),
}));
vi.mock('@/components/ui/toast', () => ({ toast: seen.toast }));
vi.mock('./me-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./me-client')>()),
  goToFreshSignIn: seen.freshSignIn,
}));

import { AuthenticatorSetup } from './authenticator-setup';

const SECRET = 'JBSWY3DPEHPK3PXP';
const SETUP = { uri: `otpauth://totp/Business%20OS:penny?secret=${SECRET}`, secret: SECRET };

type FetchMock = Mock<(url: string, init?: RequestInit) => Promise<Response>>;
let fetchMock: FetchMock;
let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;
let onDone: Mock<() => void>;
let onCancel: Mock<() => void>;
let writeText: Mock<(text: string) => Promise<void>>;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function settle() {
  await act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
}

function button(name: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name,
  );
  if (!found) throw new Error(`No button ${name}`);
  return found;
}
function codeInput(): HTMLInputElement {
  const labelEl = Array.from(document.querySelectorAll('label')).find(
    (l) => l.textContent?.trim() === '6-digit code',
  );
  const el = labelEl ? document.getElementById(labelEl.htmlFor) : null;
  if (!(el instanceof HTMLInputElement)) throw new Error('No code input');
  return el;
}
const starts = () =>
  fetchMock.mock.calls.filter(([url]) => url === '/api/me/security/authenticator-app');
const verifies = () =>
  fetchMock.mock.calls.filter(([url]) => url === '/api/me/security/authenticator-app/verify');

async function show(replace = false) {
  mounted = await mountForm(
    <AuthenticatorSetup replace={replace} onDone={onDone} onCancel={onCancel} />,
  );
  await settle();
}

beforeEach(() => {
  for (const fn of Object.values(seen.toast)) fn.mockReset();
  seen.freshSignIn.mockReset();
  onDone = vi.fn();
  onCancel = vi.fn();
  writeText = vi.fn(() => Promise.resolve());
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  fetchMock = vi.fn((url: string) => {
    if (url === '/api/me/security/authenticator-app') return Promise.resolve(json(200, SETUP));
    return Promise.resolve(new Response(null, { status: 204 }));
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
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

describe('AuthenticatorSetup', () => {
  it('starts the setup, shows the QR code and the secret, and verifies the code', async () => {
    await show();
    expect(starts()).toHaveLength(1);
    expect(JSON.parse(starts()[0]?.[1]?.body as string)).toEqual({ replace: false });
    expect(document.querySelector('svg[role="img"]')).not.toBeNull();
    expect(document.body.textContent?.replace(/\s/g, '')).toContain(SECRET);

    await fill(codeInput(), '123456');
    await click(button('Verify'));
    await settle();
    expect(JSON.parse(verifies()[0]?.[1]?.body as string)).toEqual({ code: '123456' });
    expect(seen.toast.success).toHaveBeenCalledWith('Authenticator app set up');
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('sends replace when replacing', async () => {
    await show(true);
    expect(JSON.parse(starts()[0]?.[1]?.body as string)).toEqual({ replace: true });
  });

  it('asks for all six digits before verifying', async () => {
    await show();
    await fill(codeInput(), '123');
    await click(button('Verify'));
    expect(document.body.textContent).toContain('Enter the 6-digit code from the app.');
    expect(verifies()).toHaveLength(0);
  });

  it('keeps the same QR code on a wrong code, clears the box and says so on its line', async () => {
    await show();
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(
        json(400, {
          error: {
            code: 'code_wrong',
            message: 'That code did not match. Check the app and try again.',
          },
        }),
      ),
    );
    await fill(codeInput(), '000000');
    await click(button('Verify'));
    await settle();
    expect(document.body.textContent).toContain(
      'That code did not match. Check the app and try again.',
    );
    expect(codeInput().getAttribute('aria-invalid')).toBe('true');
    expect(codeInput().value).toBe('');
    expect(starts()).toHaveLength(1);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('copies the secret without putting it in the toast', async () => {
    await show();
    await click(button('Copy secret'));
    await settle();
    expect(writeText).toHaveBeenCalledWith(SECRET);
    expect(seen.toast.success).toHaveBeenCalledWith('Secret copied');
    const toasted = JSON.stringify([
      ...seen.toast.success.mock.calls,
      ...seen.toast.error.mock.calls,
    ]);
    expect(toasted).not.toContain(SECRET);
  });

  it('sends the person to sign in again when the start needs a recent sign-in', async () => {
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(
        json(401, {
          error: { code: 'step_up_required', message: 'Sign in again to change this.' },
        }),
      ),
    );
    await show();
    expect(seen.freshSignIn).toHaveBeenCalledTimes(1);
  });

  it('toasts a refused start and closes the setup', async () => {
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(
        json(403, {
          error: {
            code: 'method_not_allowed',
            message: 'Your organisation does not allow this kind of sign-in method.',
          },
        }),
      ),
    );
    await show();
    expect(seen.toast.error).toHaveBeenCalledWith(
      'Your organisation does not allow this kind of sign-in method.',
    );
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('cancels on request', async () => {
    await show();
    await click(button('Cancel'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
