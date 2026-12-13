// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, fill, mountForm, submit } from '@/test/form-interactions';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  addConnectionAction: vi.fn(),
  testConnectionAction: vi.fn(),
  disableConnectionAction: vi.fn(),
  retryCallAction: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock('./actions', () => ({
  addConnectionAction: mocks.addConnectionAction,
  testConnectionAction: mocks.testConnectionAction,
  disableConnectionAction: mocks.disableConnectionAction,
  retryCallAction: mocks.retryCallAction,
}));
vi.mock('@/components/ui/toast', () => ({ toast: { success: mocks.success, error: mocks.error } }));

const { AddConnectionButton, DisableConnectionButton, RetryCallButton, TestConnectionButton } =
  await import('./connection-forms');

const CID = '11111111-1111-4111-8111-111111111111';
const LID = '33333333-3333-4333-8333-333333333333';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ADAPTER = {
  key: 'echo',
  operations: ['echo'],
  hasInbound: true,
  hasCredentials: true,
};
const PLAIN = { key: 'plain', operations: [], hasInbound: false, hasCredentials: false };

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
const sent = (call: number) => mocks.addConnectionAction.mock.calls[call]?.[1] as FormData;

describe('add connection', () => {
  it('opens Add connection, shows Credentials only for an adapter that has them, adds and closes', async () => {
    mocks.addConnectionAction.mockResolvedValue({
      status: 'ok',
      message: 'Added Echo test. Press Test connection to switch it on.',
    });
    const mounted = await mountForm(<AddConnectionButton adapters={[ADAPTER, PLAIN]} />);

    await click(button('Add connection'));
    expect(document.querySelector('textarea[name="credentials"]')).not.toBeNull();
    await fill(document.querySelector('input[name="name"]'), 'Echo test');
    await submit(document.body);
    await settle();

    const data = sent(0);
    expect(data.get('adapterKey')).toBe('echo');
    expect(data.get('name')).toBe('Echo test');
    expect(data.get('config')).toBe('{}');
    expect(data.get('credentials')).toBe('');
    expect(data.get('idempotencyKey')).toMatch(UUID);
    expect(mocks.success).toHaveBeenCalledWith(
      'Added Echo test. Press Test connection to switch it on.',
    );
    expect(dialog()).toBeNull();
    await mounted.unmount();

    await mountForm(<AddConnectionButton adapters={[PLAIN]} />);
    await click(button('Add connection'));
    expect(document.querySelector('textarea[name="credentials"]')).toBeNull();
  });
});

describe('test connection', () => {
  it('runs once at a time and toasts the answer', async () => {
    mocks.testConnectionAction.mockResolvedValue({
      status: 'error',
      message: 'The test failed: Provider answered 401',
    });
    await mountForm(<TestConnectionButton id={CID} name="Echo test" />);

    await click(button('Test connection Echo test'));
    await settle();

    expect(mocks.testConnectionAction).toHaveBeenCalledExactlyOnceWith(CID);
    expect(mocks.error).toHaveBeenCalledWith('Connection test', {
      description: 'The test failed: Provider answered 401',
    });
  });
});

describe('disable connection', () => {
  it('asks first; a failed try keeps the same key for the retry', async () => {
    mocks.disableConnectionAction
      .mockResolvedValueOnce({
        status: 'error',
        message: 'This record was changed by someone else',
      })
      .mockResolvedValueOnce({ status: 'ok', message: 'Disabled Echo test.' });
    await mountForm(<DisableConnectionButton id={CID} name="Echo test" version={2} />);

    await click(button('Disable Echo test'));
    expect(dialog()?.textContent).toContain('Disable Echo test?');
    await click(dialogButton('Disable connection'));
    await settle();
    expect(dialog()).not.toBeNull();

    await click(dialogButton('Disable connection'));
    await settle();

    expect(mocks.disableConnectionAction.mock.calls[0]?.[0]).toBe(CID);
    expect(mocks.disableConnectionAction.mock.calls[0]?.[1]).toBe(2);
    expect(mocks.disableConnectionAction.mock.calls[1]?.[0]).toBe(CID);
    const first: unknown = mocks.disableConnectionAction.mock.calls[0]?.[2];
    const second: unknown = mocks.disableConnectionAction.mock.calls[1]?.[2];
    expect(first).toMatch(UUID);
    expect(second).toBe(first);
    expect(mocks.success).toHaveBeenCalledWith('Disabled Echo test.');
  });
});

describe('retry call', () => {
  it('asks first and retries the call', async () => {
    mocks.retryCallAction.mockResolvedValue({
      status: 'ok',
      message: 'Queued again. It runs within a few seconds.',
    });
    const label = 'echo from 4 Dec 2026, 11:45';
    await mountForm(<RetryCallButton connectionId={CID} callId={LID} label={label} />);

    await click(button(`Retry ${label}`));
    await click(dialogButton('Retry call'));
    await settle();

    expect(mocks.retryCallAction).toHaveBeenCalledExactlyOnceWith(
      CID,
      LID,
      expect.stringMatching(UUID),
    );
    expect(mocks.success).toHaveBeenCalledWith('Queued again. It runs within a few seconds.');
  });
});
