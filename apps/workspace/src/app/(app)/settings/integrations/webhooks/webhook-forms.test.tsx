// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, fill, mountForm, submit } from '@/test/form-interactions';

vi.mock('server-only', () => ({}));
const mocks = vi.hoisted(() => ({
  addWebhookAction: vi.fn(),
  sendWebhookTestAction: vi.fn(),
  pauseWebhookAction: vi.fn(),
  resumeWebhookAction: vi.fn(),
  deleteWebhookAction: vi.fn(),
  replayDeliveryAction: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock('./actions', () => ({
  addWebhookAction: mocks.addWebhookAction,
  sendWebhookTestAction: mocks.sendWebhookTestAction,
  pauseWebhookAction: mocks.pauseWebhookAction,
  resumeWebhookAction: mocks.resumeWebhookAction,
  deleteWebhookAction: mocks.deleteWebhookAction,
  replayDeliveryAction: mocks.replayDeliveryAction,
}));
vi.mock('@/components/ui/toast', () => ({ toast: { success: mocks.success, error: mocks.error } }));

const {
  AddWebhookButton,
  SendTestButton,
  PauseButton,
  ResumeButton,
  DeleteWebhookButton,
  ReplayButton,
} = await import('./webhook-forms');

const WID = '11111111-1111-4111-8111-111111111111';
const DID = '33333333-3333-4333-8333-333333333333';
const SECRET = 'a'.repeat(64);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const EVENT_TYPES = [
  {
    type: 'approval.decided',
    description: 'An approval request was approved, returned or rejected.',
  },
] as const;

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
const sent = (call: number) => mocks.addWebhookAction.mock.calls[call]?.[1] as FormData;

async function addBooks() {
  await click(button('Add webhook'));
  await fill(document.querySelector('input[name="name"]'), 'Books');
  await fill(document.querySelector('input[name="url"]'), 'https://books.example.com/hook');
  await click(document.querySelector('[role="checkbox"]'));
  await submit(document.body);
  await settle();
}

describe('add webhook', () => {
  it('opens Add webhook, ticks an event, adds, then shows the secret once with Copy signing secret and Done', async () => {
    mocks.addWebhookAction.mockResolvedValue({
      status: 'ok',
      message: 'Added Books.',
      secret: SECRET,
      webhookName: 'Books',
    });
    await mountForm(<AddWebhookButton eventTypes={EVENT_TYPES} />);

    await addBooks();

    const data = sent(0);
    expect(data.get('name')).toBe('Books');
    expect(data.get('url')).toBe('https://books.example.com/hook');
    expect(data.getAll('eventTypes')).toEqual(['approval.decided']);
    expect(data.get('idempotencyKey')).toMatch(UUID);

    const text = dialog()?.textContent ?? '';
    expect(text).toContain('This signing secret is shown once. Copy it now.');
    expect(text).toContain(SECRET);
    expect(dialogButton('Copy signing secret')).not.toBeNull();
    expect(dialogButton('Done')).not.toBeNull();
  });

  it('forgets the secret when closed and opened again', async () => {
    mocks.addWebhookAction.mockResolvedValue({
      status: 'ok',
      message: 'Added Books.',
      secret: SECRET,
      webhookName: 'Books',
    });
    await mountForm(<AddWebhookButton eventTypes={EVENT_TYPES} />);

    await addBooks();
    await click(dialogButton('Done'));
    await settle();
    await click(button('Add webhook'));

    expect(document.querySelector('[data-testid="token-once-value"]')).toBeNull();
    expect((document.querySelector('input[name="name"]') as HTMLInputElement).value).toBe('');

    await fill(document.querySelector('input[name="name"]'), 'Books');
    await fill(document.querySelector('input[name="url"]'), 'https://books.example.com/hook');
    await click(document.querySelector('[role="checkbox"]'));
    await submit(document.body);
    await settle();
    expect(sent(1).get('idempotencyKey')).toMatch(UUID);
    expect(sent(1).get('idempotencyKey')).not.toBe(sent(0).get('idempotencyKey'));
  });
});

describe('webhook row buttons', () => {
  it('Send test and Pause call their actions and toast the answer', async () => {
    mocks.sendWebhookTestAction.mockResolvedValue({
      status: 'ok',
      message: 'The test delivery was answered with 204.',
    });
    mocks.pauseWebhookAction.mockResolvedValue({ status: 'ok', message: 'Paused Books.' });
    await mountForm(
      <>
        <SendTestButton id={WID} name="Books" />
        <PauseButton id={WID} name="Books" version={3} />
      </>,
    );

    await click(button('Send test to Books'));
    await settle();
    await click(button('Pause Books'));
    await settle();

    expect(mocks.sendWebhookTestAction).toHaveBeenCalledExactlyOnceWith(WID);
    expect(mocks.pauseWebhookAction).toHaveBeenCalledExactlyOnceWith(
      WID,
      3,
      expect.stringMatching(UUID),
    );
    expect(mocks.success).toHaveBeenCalledTimes(2);
  });

  it('Resume explains the test and the seven-day catch-up, and shows the refusal', async () => {
    mocks.resumeWebhookAction.mockResolvedValue({
      status: 'error',
      message: 'The test delivery failed, so the webhook was not turned on.',
    });
    await mountForm(<ResumeButton id={WID} name="Books" version={3} />);

    await click(button('Resume Books'));
    const text = dialog()?.textContent ?? '';
    expect(text).toContain('Resume Books?');
    expect(text).toContain('sends a test delivery first');
    expect(text).toContain(
      'Matching events from the last seven days that have not yet been queued can then be sent',
    );

    await click(dialogButton('Send test and resume'));
    await settle();

    expect(mocks.resumeWebhookAction).toHaveBeenCalledExactlyOnceWith(
      WID,
      3,
      expect.stringMatching(UUID),
    );
    expect(mocks.error).toHaveBeenCalledWith('Could not resume the webhook', {
      description: 'The test delivery failed, so the webhook was not turned on.',
    });
    expect(dialog()).not.toBeNull();
  });

  it('Delete asks first and Cancel changes nothing', async () => {
    mocks.deleteWebhookAction.mockResolvedValue({ status: 'ok', message: 'Webhook deleted.' });
    await mountForm(<DeleteWebhookButton id={WID} name="Books" />);

    await click(button('Delete Books'));
    const text = dialog()?.textContent ?? '';
    expect(text).toContain('Delete Books?');
    expect(text).toContain('This cannot be undone');
    await click(dialogButton('Cancel'));
    await settle();
    expect(mocks.deleteWebhookAction).not.toHaveBeenCalled();

    await click(button('Delete Books'));
    await click(dialogButton('Delete webhook'));
    await settle();
    expect(mocks.deleteWebhookAction).toHaveBeenCalledExactlyOnceWith(
      WID,
      expect.stringMatching(UUID),
    );
  });

  it('Replay asks first and sends the delivery again', async () => {
    mocks.replayDeliveryAction.mockResolvedValue({
      status: 'ok',
      message: 'Sent again. The new delivery is at the top of the list.',
    });
    await mountForm(
      <ReplayButton
        subscriptionId={WID}
        deliveryId={DID}
        label="approval.decided from 4 Dec 2026, 11:45"
      />,
    );

    await click(button('Replay approval.decided from 4 Dec 2026, 11:45'));
    await click(dialogButton('Replay delivery'));
    await settle();

    expect(mocks.replayDeliveryAction).toHaveBeenCalledExactlyOnceWith(
      WID,
      DID,
      expect.stringMatching(UUID),
    );
    expect(mocks.success).toHaveBeenCalledWith(
      'Sent again. The new delivery is at the top of the list.',
    );
  });
});
