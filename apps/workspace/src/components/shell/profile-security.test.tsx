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
// The setup flow has its own tests.
vi.mock('./authenticator-setup', () => ({
  AuthenticatorSetup: (props: { onDone: () => void }) => (
    <div data-testid="authenticator-setup">
      <button type="button" onClick={props.onDone}>
        Fake verified
      </button>
    </div>
  ),
}));
vi.mock('./profile-sessions', () => ({ ProfileSessions: () => null }));

import type { MySecurity } from '@bos/contracts';

import { ProfileSecurity } from './profile-security';

const BASE: MySecurity = {
  hasPassword: true,
  authenticatorApp: true,
  authenticatorAppRemovable: true,
  passkeys: [{ id: 'pk-1', name: 'Work laptop', removable: true }],
  securityKeys: [{ id: 'u2f-1', name: 'Blue key', removable: true }],
  policy: {
    forceMfa: false,
    authenticatorAppAllowed: true,
    securityKeysAllowed: true,
    passkeysAllowed: true,
  },
};
const SECOND_STEP =
  'Your organisation requires a second step. Add another before removing this one.';
const ONLY_WAY_IN =
  'This is your only way to sign in. Set a password or add another passkey first.';

/** The tooltip a blocked Remove shows once it has focus. */
async function tooltipOf(remove: HTMLElement): Promise<string> {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  await act(() => Promise.resolve(remove.focus()));
  await settle();
  return document.querySelector('[role="tooltip"]')?.textContent ?? '';
}

type FetchMock = Mock<(url: string, init?: RequestInit) => Promise<Response>>;
let fetchMock: FetchMock;
let security: MySecurity;
let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refused = (status: number, code: string, message: string) =>
  json(status, { error: { code, message } });

async function settle() {
  await act(async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  });
}

function buttons(name: string): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('button, a')).filter(
    (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name,
  );
}
function button(name: string): HTMLElement {
  const found = buttons(name)[0];
  if (!found) throw new Error(`No button ${name}`);
  return found;
}
function input(label: string): HTMLInputElement {
  const labelEl = Array.from(document.querySelectorAll('label')).find(
    (l) => l.textContent?.trim() === label,
  );
  const el = labelEl ? document.getElementById(labelEl.htmlFor) : null;
  if (!(el instanceof HTMLInputElement)) throw new Error(`No input ${label}`);
  return el;
}
const section = () => document.querySelector('section') as HTMLElement;
const securityReads = () => fetchMock.mock.calls.filter(([url]) => url === '/api/me/security');
const call = (url: string) => fetchMock.mock.calls.find(([u]) => u === url);

async function show(overrides: Partial<MySecurity> = {}) {
  security = { ...BASE, ...overrides, policy: { ...BASE.policy, ...overrides.policy } };
  mounted = await mountForm(<ProfileSecurity />);
  await settle();
}

beforeEach(() => {
  for (const fn of Object.values(seen.toast)) fn.mockReset();
  seen.freshSignIn.mockReset();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  fetchMock = vi.fn((url: string) => {
    if (url === '/api/me/security') return Promise.resolve(json(200, security));
    return Promise.resolve(new Response(null, { status: 204 }));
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

describe('password', () => {
  it('changes the password with the current one as proof', async () => {
    await show();
    await click(button('Change password'));
    await fill(input('Current password'), 'old-secret');
    await fill(input('New password'), 'new-secret-123');
    await fill(input('Confirm new password'), 'new-secret-123');
    await click(button('Save password'));
    await settle();
    const sent = call('/api/me/security/password');
    expect(sent?.[1]?.method).toBe('POST');
    expect(JSON.parse(sent?.[1]?.body as string)).toEqual({
      currentPassword: 'old-secret',
      newPassword: 'new-secret-123',
    });
    expect(seen.toast.success).toHaveBeenCalledWith('Password changed');
    expect(() => input('Current password')).toThrow();
  });

  it('checks the fields before sending: empty and not matching', async () => {
    await show();
    await click(button('Change password'));
    await fill(input('New password'), 'a');
    await fill(input('Confirm new password'), 'b');
    await click(button('Save password'));
    expect(section().textContent).toContain('Enter your current password.');
    expect(section().textContent).toContain('The passwords do not match.');
    expect(input('Confirm new password').getAttribute('aria-invalid')).toBe('true');
    expect(call('/api/me/security/password')).toBeUndefined();
  });

  it('says a pasted password is too long instead of cutting it short', async () => {
    await show();
    await click(button('Change password'));
    const long = 'x'.repeat(201);
    await fill(input('Current password'), 'old');
    await fill(input('New password'), long);
    expect(input('New password').value).toBe(long);
    await fill(input('Confirm new password'), long);
    await click(button('Save password'));
    expect(section().textContent).toContain('Use at most 200 characters.');
    expect(call('/api/me/security/password')).toBeUndefined();
  });

  /** The field's own reserved message line: the element its input names in `aria-describedby`. */
  function messageLine(label: string): string {
    const ids = input(label).getAttribute('aria-describedby')?.split(' ') ?? [];
    const line = ids
      .map((id) => document.getElementById(id))
      .find((el) => el?.hasAttribute('data-message'));
    return line?.textContent ?? '';
  }

  it('puts a wrong current password and a weak new one on their own fields, and toasts them too', async () => {
    await show();
    await click(button('Change password'));
    await fill(input('Current password'), 'nope');
    await fill(input('New password'), 'short');
    await fill(input('Confirm new password'), 'short');
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(refused(400, 'current_password_wrong', 'The current password is not right.')),
    );
    await click(button('Save password'));
    await settle();
    expect(input('Current password').getAttribute('aria-invalid')).toBe('true');
    expect(messageLine('Current password')).toBe('The current password is not right.');
    expect(seen.toast.error).toHaveBeenLastCalledWith('The current password is not right.');

    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(refused(400, 'password_policy', 'Use at least 12 characters.')),
    );
    await click(button('Save password'));
    await settle();
    expect(input('New password').getAttribute('aria-invalid')).toBe('true');
    expect(messageLine('New password')).toBe('Use at least 12 characters.');
    expect(input('Current password').getAttribute('aria-invalid')).toBeNull();
    expect(seen.toast.error).toHaveBeenLastCalledWith('Use at least 12 characters.');
  });

  it('switches the row to Set a password when the API says the person has none', async () => {
    await show();
    await click(button('Change password'));
    await fill(input('Current password'), 'old');
    await fill(input('New password'), 'new-secret-123');
    await fill(input('Confirm new password'), 'new-secret-123');
    security = { ...security, hasPassword: false };
    const before = securityReads().length;
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(
        refused(
          409,
          'no_password',
          "You don't have a password yet. Use 'Set a password' to get a link by email.",
        ),
      ),
    );
    await click(button('Save password'));
    await settle();
    expect(seen.toast.error).toHaveBeenCalledWith(
      "You don't have a password yet. Use 'Set a password' to get a link by email.",
    );
    expect(securityReads().length).toBe(before + 1);
    expect(button('Set a password')).toBeTruthy();
    expect(() => input('Current password')).toThrow();
  });

  it('emails a set-password link to someone with no password', async () => {
    await show({ hasPassword: false });
    expect(buttons('Change password')).toHaveLength(0);
    await click(button('Set a password'));
    await settle();
    expect(call('/api/me/security/password-link')?.[1]?.method).toBe('POST');
    expect(seen.toast.success).toHaveBeenCalledWith('We emailed you a link to set your password.');
  });
});

describe('authenticator app', () => {
  it('opens the setup from Set up when there is no app', async () => {
    await show({ authenticatorApp: false });
    expect(section().textContent).toContain('Not set up');
    await click(button('Set up'));
    expect(section().querySelector('[data-testid="authenticator-setup"]')).not.toBeNull();
  });

  it('warns before Replace, then opens the setup', async () => {
    await show();
    await click(button('Replace'));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Your current authenticator stops working now. If you close this before entering a code, you'll set up a new one at your next sign-in.",
    );
    expect(section().querySelector('[data-testid="authenticator-setup"]')).toBeNull();
    await click(button('Replace app'));
    await settle();
    expect(section().querySelector('[data-testid="authenticator-setup"]')).not.toBeNull();
  });

  it('shows the app as on after the code is verified, then reads the flags again, so a key it freed can go', async () => {
    await show({
      authenticatorApp: false,
      authenticatorAppRemovable: false,
      securityKeys: [{ id: 'u2f-1', name: 'Blue key', removable: false }],
      policy: { ...BASE.policy, forceMfa: true },
    });
    expect(button('Remove security key Blue key').getAttribute('aria-disabled')).toBe('true');
    await click(button('Set up'));
    // The API's read includes its own recent changes, so it already knows about the new app.
    security = {
      ...security,
      authenticatorApp: true,
      authenticatorAppRemovable: true,
      securityKeys: [{ id: 'u2f-1', name: 'Blue key', removable: true }],
    };
    await click(button('Fake verified'));
    await settle();
    expect(section().querySelector('[data-testid="authenticator-setup"]')).toBeNull();
    expect(section().textContent).toContain('On');
    expect(securityReads()).toHaveLength(2);
    expect(button('Remove security key Blue key').getAttribute('aria-disabled')).toBeNull();
  });

  it('offers no Set up when the organisation does not allow authenticator apps', async () => {
    await show({
      authenticatorApp: false,
      policy: { ...BASE.policy, authenticatorAppAllowed: false },
    });
    expect(section().textContent).not.toContain('Authenticator app');
  });

  it('removes the app after a confirmation', async () => {
    await show();
    await click(button('Remove authenticator app'));
    const confirm = document.querySelector('[role="dialog"]');
    expect(confirm?.textContent).toContain('Remove your authenticator app?');
    expect(call('/api/me/security/authenticator-app')).toBeUndefined();
    security = { ...security, authenticatorApp: false, authenticatorAppRemovable: false };
    await click(button('Remove app'));
    await settle();
    expect(call('/api/me/security/authenticator-app')?.[1]?.method).toBe('DELETE');
    expect(seen.toast.success).toHaveBeenCalledWith('Authenticator app removed');
    // The row follows the removal at once; the flags of what is left are read again.
    expect(section().textContent).toContain('Not set up');
    expect(securityReads()).toHaveLength(2);
  });

  it('keeps Remove focusable but blocked, with the reason, when the API says the app is not removable', async () => {
    // forceMfa is off here: the flag from the API decides, not a rule in the browser.
    await show({ authenticatorAppRemovable: false });
    const remove = button('Remove authenticator app');
    expect(remove.getAttribute('aria-disabled')).toBe('true');
    expect(remove.hasAttribute('disabled')).toBe(false);
    await click(remove);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(await tooltipOf(remove)).toContain(SECOND_STEP);
  });

  it('offers Remove when the API says the app is removable, whatever the browser could guess', async () => {
    await show({ securityKeys: [], policy: { ...BASE.policy, forceMfa: true } });
    expect(button('Remove authenticator app').getAttribute('aria-disabled')).toBeNull();
  });

  it('sends the person to sign in again when the API asks for a recent sign-in', async () => {
    await show();
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(refused(401, 'step_up_required', 'Sign in again to change this.')),
    );
    await click(button('Remove authenticator app'));
    await click(button('Remove app'));
    await settle();
    expect(seen.freshSignIn).toHaveBeenCalledTimes(1);
    expect(seen.toast.error).not.toHaveBeenCalled();
  });

  it('toasts a guard refusal from the server and reloads the list', async () => {
    await show();
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(
        refused(
          409,
          'last_second_factor',
          'Your organisation requires a second step. Add another before removing this one.',
        ),
      ),
    );
    const before = securityReads().length;
    await click(button('Remove authenticator app'));
    await click(button('Remove app'));
    await settle();
    expect(seen.toast.error).toHaveBeenCalledWith(
      'Your organisation requires a second step. Add another before removing this one.',
    );
    expect(securityReads().length).toBe(before + 1);
  });
});

describe('passkeys and security keys', () => {
  it('drops a removed passkey from the list at once, then reads the flags of the rest again', async () => {
    await show({
      hasPassword: false,
      passkeys: [
        { id: 'pk-1', name: 'Work laptop', removable: true },
        { id: 'pk-2', name: 'Phone', removable: true },
      ],
    });
    // Without a password, the passkey left is now the only way in.
    security = { ...security, passkeys: [{ id: 'pk-2', name: 'Phone', removable: false }] };
    await click(button('Remove passkey Work laptop'));
    await click(button('Remove passkey'));
    await settle();
    expect(section().textContent).not.toContain('Work laptop');
    expect(securityReads()).toHaveLength(2);
    expect(button('Remove passkey Phone').getAttribute('aria-disabled')).toBe('true');
  });

  it('trims the name the browser gave a key', async () => {
    await show({ passkeys: [{ id: 'pk-9', name: ' Linux, Chrome Headless', removable: true }] });
    expect(button('Remove passkey Linux, Chrome Headless')).toBeTruthy();
    expect(section().querySelector('li span')?.textContent).toBe('Linux, Chrome Headless');
  });

  it('lists them by name, each with Remove', async () => {
    await show();
    expect(section().textContent).toContain('Work laptop');
    expect(section().textContent).toContain('Blue key');
    expect(button('Remove passkey Work laptop')).toBeTruthy();
    expect(button('Remove security key Blue key')).toBeTruthy();
  });

  it('removes a passkey by its id after a confirmation naming it', async () => {
    await show();
    await click(button('Remove passkey Work laptop'));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Work laptop');
    await click(button('Remove passkey'));
    await settle();
    expect(call('/api/me/security/passkeys/pk-1')?.[1]?.method).toBe('DELETE');
    expect(seen.toast.success).toHaveBeenCalledWith('Passkey removed');
  });

  it('removes a security key by its id', async () => {
    await show();
    await click(button('Remove security key Blue key'));
    await click(button('Remove security key'));
    await settle();
    expect(call('/api/me/security/security-keys/u2f-1')?.[1]?.method).toBe('DELETE');
    expect(seen.toast.success).toHaveBeenCalledWith('Security key removed');
  });

  it('opens a blank tab on the click, then points it at the page the API names for that kind', async () => {
    const PAGE = 'https://auth.test/ui/v2/login/passkey/set?loginName=rich';
    const tab = { opener: {} as unknown, location: { href: '' }, close: vi.fn() };
    const open = vi.fn(() => tab);
    vi.stubGlobal('open', open);
    await show();
    fetchMock.mockImplementationOnce(() => Promise.resolve(json(200, { url: PAGE })));
    await click(button('Add passkey (opens in a new tab)'));
    // Opened inside the click itself, before the API answers, so no popup blocker stops it.
    expect(open).toHaveBeenCalledWith('', '_blank');
    await settle();
    expect(call('/api/me/security/add-key/passkey')?.[1]?.method).toBe('POST');
    expect(tab.opener).toBeNull();
    expect(tab.location.href).toBe(PAGE);
    expect(tab.close).not.toHaveBeenCalled();

    fetchMock.mockImplementationOnce(() => Promise.resolve(json(200, { url: PAGE })));
    await click(button('Add security key (opens in a new tab)'));
    await settle();
    expect(call('/api/me/security/add-key/security_key')?.[1]?.method).toBe('POST');
  });

  it('closes the blank tab and says why when the API refuses', async () => {
    const tab = { opener: null, location: { href: '' }, close: vi.fn() };
    vi.stubGlobal(
      'open',
      vi.fn(() => tab),
    );
    await show();
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(
        refused(
          403,
          'method_not_allowed',
          'Your organisation does not allow this kind of sign-in method.',
        ),
      ),
    );
    await click(button('Add security key (opens in a new tab)'));
    await settle();
    expect(tab.close).toHaveBeenCalledTimes(1);
    expect(tab.location.href).toBe('');
    expect(seen.toast.error).toHaveBeenCalledWith(
      'Your organisation does not allow this kind of sign-in method.',
    );
  });

  it('closes the blank tab and sends the person to sign in again when the API asks for it', async () => {
    const tab = { opener: null, location: { href: '' }, close: vi.fn() };
    vi.stubGlobal(
      'open',
      vi.fn(() => tab),
    );
    await show();
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(refused(401, 'step_up_required', 'Sign in again to change this.')),
    );
    await click(button('Add passkey (opens in a new tab)'));
    await settle();
    expect(tab.close).toHaveBeenCalledTimes(1);
    expect(seen.freshSignIn).toHaveBeenCalledTimes(1);
    expect(seen.toast.error).not.toHaveBeenCalled();
  });

  it('says so, without calling the API, when the browser blocks the new tab', async () => {
    vi.stubGlobal(
      'open',
      vi.fn(() => null),
    );
    await show();
    await click(button('Add passkey (opens in a new tab)'));
    await settle();
    expect(call('/api/me/security/add-key/passkey')).toBeUndefined();
    expect(seen.toast.error).toHaveBeenCalledTimes(1);
  });

  it('hides Add when the organisation does not allow the kind', async () => {
    await show({ policy: { ...BASE.policy, passkeysAllowed: false, securityKeysAllowed: false } });
    expect(buttons('Add passkey (opens in a new tab)')).toHaveLength(0);
    expect(buttons('Add security key (opens in a new tab)')).toHaveLength(0);
  });

  it('still lets existing ones go when the organisation no longer allows the kind', async () => {
    await show({ policy: { ...BASE.policy, passkeysAllowed: false, securityKeysAllowed: false } });
    expect(button('Remove passkey Work laptop').getAttribute('aria-disabled')).toBeNull();
    expect(button('Remove security key Blue key').getAttribute('aria-disabled')).toBeNull();
  });

  it('blocks only the passkey the API marks, and says it is the only way in when there is no password', async () => {
    await show({
      hasPassword: false,
      passkeys: [
        { id: 'pk-1', name: 'Work laptop', removable: false },
        { id: 'pk-2', name: 'Phone', removable: true },
      ],
    });
    expect(button('Remove passkey Phone').getAttribute('aria-disabled')).toBeNull();
    const remove = button('Remove passkey Work laptop');
    expect(remove.getAttribute('aria-disabled')).toBe('true');
    expect(await tooltipOf(remove)).toContain(ONLY_WAY_IN);
  });

  it('offers Remove on the last passkey of someone with no password when the API allows it', async () => {
    await show({ hasPassword: false });
    expect(button('Remove passkey Work laptop').getAttribute('aria-disabled')).toBeNull();
  });

  it('blocks a security key the API marks, with the second-step reason', async () => {
    await show({ securityKeys: [{ id: 'u2f-1', name: 'Blue key', removable: false }] });
    const remove = button('Remove security key Blue key');
    expect(remove.getAttribute('aria-disabled')).toBe('true');
    expect(await tooltipOf(remove)).toContain(SECOND_STEP);
  });

  it('reads the list again when the window regains focus, so a key added in the other tab shows', async () => {
    await show();
    security = {
      ...security,
      passkeys: [...security.passkeys, { id: 'pk-2', name: 'Phone', removable: true }],
    };
    await act(() => Promise.resolve(window.dispatchEvent(new Event('focus'))));
    await settle();
    expect(section().textContent).toContain('Phone');
  });
});

describe('loading', () => {
  it('says so, with a retry, when the methods cannot be read', async () => {
    fetchMock.mockImplementationOnce(() =>
      Promise.resolve(json(502, { error: { message: 'The server is not answering.' } })),
    );
    await show();
    expect(section().textContent).toContain('Your sign-in methods could not be loaded.');
    await click(button('Try again'));
    await settle();
    expect(section().textContent).toContain('Work laptop');
  });
});
