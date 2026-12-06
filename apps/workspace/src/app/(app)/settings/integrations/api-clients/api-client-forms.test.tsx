// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, fill, mountForm, submit } from '@/test/form-interactions';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  createApiClientAction: vi.fn(),
  revokeApiClientAction: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock('./actions', () => ({
  createApiClientAction: mocks.createApiClientAction,
  revokeApiClientAction: mocks.revokeApiClientAction,
}));
vi.mock('@/components/ui/toast', () => ({ toast: { success: mocks.success, error: mocks.error } }));

const { NewApiClientButton, RevokeApiClientButton } = await import('./api-client-forms');

const ID = '11111111-1111-4111-8111-111111111111';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PERMISSIONS = [{ key: 'crm.lead.write', label: 'Create leads' }] as const;
const CREATED_STATE = {
  status: 'ok',
  message: 'Created Web.',
  token: 'tok_abc',
  clientName: 'Web',
  clientId: 'web@bos',
  tokenUrl: 'https://auth.example.test/oauth/v2/token',
  scope: 'openid',
};

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

async function settle() {
  for (let i = 0; i < 4; i += 1) await act(() => Promise.resolve());
}

const button = (label: string, root: ParentNode = document) =>
  [...root.querySelectorAll('button')].find(
    (b) => b.textContent === label || b.getAttribute('aria-label') === label,
  ) ?? null;
const dialog = () => document.querySelector('[role="dialog"], [role="alertdialog"]');
const dialogButton = (label: string) => {
  const open = dialog();
  return open ? button(label, open) : null;
};
const sent = (call: number) => mocks.createApiClientAction.mock.calls[call]?.[1] as FormData;

async function createWeb() {
  await click(button('New API client'));
  await fill(document.querySelector('input[name="name"]'), 'Web');
  await submit(document.body);
  await settle();
}

describe('new API client', () => {
  it('opens New API client, ticks Create leads, creates, then shows the token once with Copy token and Done', async () => {
    mocks.createApiClientAction.mockResolvedValue(CREATED_STATE);
    await mountForm(<NewApiClientButton permissions={PERMISSIONS} />);

    await createWeb();

    const data = sent(0);
    expect(data.get('name')).toBe('Web');
    expect(data.getAll('permissionKeys')).toEqual(['crm.lead.write']);
    expect(data.get('expiresIn')).toBe('90');
    expect(data.get('idempotencyKey')).toMatch(UUID);

    const text = dialog()?.textContent ?? '';
    expect(text).toContain('This token is shown once. Copy it now.');
    expect(text).toContain('tok_abc');
    expect(dialogButton('Copy token')).not.toBeNull();
    expect(dialogButton('Done')).not.toBeNull();
    expect(document.querySelector('[data-testid="api-client-id-value"]')?.textContent).toBe(
      'web@bos',
    );
    expect(document.querySelector('[data-testid="api-client-token-url-value"]')?.textContent).toBe(
      'https://auth.example.test/oauth/v2/token',
    );
    expect(document.querySelector('[data-testid="api-client-scope-value"]')?.textContent).toBe(
      'openid',
    );
    for (const label of ['Client id', 'Token address', 'Scope']) expect(text).toContain(label);
  });

  it('keeps the dialog open with the field message when the action refuses', async () => {
    mocks.createApiClientAction.mockResolvedValue({
      status: 'error',
      message: 'Check the highlighted fields.',
      fields: { name: '', expiresIn: '90' },
      fieldErrors: { name: 'Enter a name.' },
    });
    await mountForm(<NewApiClientButton permissions={PERMISSIONS} />);

    await createWeb();

    const text = dialog()?.textContent ?? '';
    expect(text).toContain('New API client');
    expect(text).toContain('Enter a name.');
    expect(document.querySelector('[data-testid="token-once-value"]')).toBeNull();
  });

  it('forgets the token when the dialog is closed and opened again', async () => {
    mocks.createApiClientAction.mockResolvedValue(CREATED_STATE);
    await mountForm(<NewApiClientButton permissions={PERMISSIONS} />);

    await createWeb();
    await click(dialogButton('Done'));
    await settle();
    await click(button('New API client'));

    expect(document.querySelector('[data-testid="token-once-value"]')).toBeNull();
    expect((document.querySelector('input[name="name"]') as HTMLInputElement).value).toBe('');

    await fill(document.querySelector('input[name="name"]'), 'Web');
    await submit(document.body);
    await settle();
    expect(sent(1).get('idempotencyKey')).toMatch(UUID);
    expect(sent(1).get('idempotencyKey')).not.toBe(sent(0).get('idempotencyKey'));
  });
});

describe('revoke API client', () => {
  it('asks before revoking, revokes on confirm, and Cancel changes nothing', async () => {
    mocks.revokeApiClientAction.mockResolvedValue({
      status: 'ok',
      message: 'Revoked Web. Its token no longer works.',
    });
    await mountForm(<RevokeApiClientButton id={ID} name="Web" />);

    await click(button('Revoke Web'));
    const text = dialog()?.textContent ?? '';
    expect(text).toContain('Revoke Web?');
    expect(text).toContain('This cannot be undone');
    await click(dialogButton('Cancel'));
    await settle();
    expect(mocks.revokeApiClientAction).not.toHaveBeenCalled();

    await click(button('Revoke Web'));
    await click(dialogButton('Revoke API client'));
    await settle();
    expect(mocks.revokeApiClientAction).toHaveBeenCalledExactlyOnceWith(
      ID,
      expect.stringMatching(UUID),
    );
    expect(mocks.success).toHaveBeenCalledWith('Revoked Web. Its token no longer works.');
  });
});
