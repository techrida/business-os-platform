import { ALERT_RULES } from '@bos/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

import { fail, ok } from '../action-state';
import {
  AVATAR_FORMAT,
  CHECK_FIELDS,
  MAIN_COMPANY_ONLY,
  SAVED,
  TEST_SENT,
  WEBHOOK_BOTH,
  WEBHOOK_FORMAT,
} from './copy';

// Settings > Alerts Server Actions: the form is checked before the API is called, the webhook never travels back
// to the browser, and unticked rules become the muted list.

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));
const revalidatePath = vi.hoisted(() => vi.fn());
vi.mock('next/cache', () => ({ revalidatePath }));
const getSession = vi.fn<() => Promise<Session | null>>();
vi.mock('@/lib/session', () => ({ getSession: () => getSession() }));
const getMe =
  vi.fn<(token: string) => Promise<{ permissions?: { permission: string; scope: string }[] }>>();
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  getMe: (session: { accessToken: string }) => getMe(session.accessToken),
}));
const api = vi.hoisted(() => ({
  getAlertSettings: vi.fn(),
  updateAlertSettings: vi.fn(),
  sendTestAlert: vi.fn(),
}));
vi.mock('@/lib/api-alerts', () => api);

const { saveAlertsAction, sendTestAlertAction } = await import('./actions');
const { ApiError } = await import('@/lib/api');

const IDLE = { status: 'idle', message: '' } as const;

function form(entries: Array<[string, string]>): FormData {
  const data = new FormData();
  for (const [name, value] of entries) data.append(name, value);
  return data;
}

const everyRule = ALERT_RULES.map((rule): [string, string] => ['on', rule]);

beforeEach(() => {
  vi.clearAllMocks();
  getSession.mockResolvedValue({
    accessToken: 't',
    orgKind: 'staff',
    roles: ['founder'],
  } as Session);
  getMe.mockResolvedValue({ permissions: [{ permission: 'admin.alerts.write', scope: 'all' }] });
  api.updateAlertSettings.mockResolvedValue({});
});

describe('the alert settings actions', () => {
  it('refuses a webhook that is not https or too long, and never sends it back', async () => {
    const state = await saveAlertsAction(
      IDLE,
      form([
        ['webhookUrl', 'http://x'],
        ['botName', 'Ops'],
      ]),
    );
    expect(state).toMatchObject({
      status: 'error',
      message: CHECK_FIELDS,
      fieldErrors: { webhookUrl: WEBHOOK_FORMAT },
    });
    expect(state.fields).not.toHaveProperty('webhookUrl');
    expect(JSON.stringify(state)).not.toContain('http://x');

    const long = await saveAlertsAction(
      IDLE,
      form([
        ['webhookUrl', 'https://' + 'a'.repeat(1000)],
        ['botName', 'Ops'],
      ]),
    );
    expect(long.fieldErrors).toEqual({ webhookUrl: WEBHOOK_FORMAT });
    expect(api.updateAlertSettings).not.toHaveBeenCalled();
  });

  it('saves the bot name and keeps the saved webhook when the field is empty', async () => {
    const state = await saveAlertsAction(
      IDLE,
      form([['webhookUrl', ''], ['botName', 'Ops'], ...everyRule]),
    );
    expect(api.updateAlertSettings).toHaveBeenCalledWith(expect.anything(), {
      botName: 'Ops',
      botAvatarUrl: '',
      mutedRules: [],
    });
    expect(state).toEqual(ok(SAVED));
    expect(revalidatePath).toHaveBeenCalledWith('/settings/alerts');
  });

  it('turns unticked rules into the muted list', async () => {
    const on = everyRule.filter(([, rule]) => rule !== 'queue.backlog' && rule !== 'backup.stale');
    await saveAlertsAction(IDLE, form([['botName', 'Ops'], ...on]));
    expect(api.updateAlertSettings.mock.calls[0]?.[1]).toMatchObject({
      mutedRules: ['queue.backlog', 'backup.stale'],
    });
  });

  it('Remove sends null; Remove with a new address is refused', async () => {
    await saveAlertsAction(
      IDLE,
      form([
        ['removeWebhook', 'yes'],
        ['botName', 'Ops'],
      ]),
    );
    expect(api.updateAlertSettings.mock.calls[0]?.[1]).toMatchObject({ webhookUrl: null });

    const both = await saveAlertsAction(
      IDLE,
      form([
        ['removeWebhook', 'yes'],
        ['webhookUrl', 'https://a.example/x'],
        ['botName', 'Ops'],
      ]),
    );
    expect(both.fieldErrors?.webhookUrl).toBe(WEBHOOK_BOTH);
    expect(api.updateAlertSettings).toHaveBeenCalledTimes(1);
  });

  it('sends the bot picture; refuses one that is not https', async () => {
    await saveAlertsAction(
      IDLE,
      form([
        ['botName', 'Ops'],
        ['botAvatarUrl', 'https://cdn.example/bot.png'],
      ]),
    );
    expect(api.updateAlertSettings.mock.calls[0]?.[1]).toMatchObject({
      botAvatarUrl: 'https://cdn.example/bot.png',
    });

    const refused = await saveAlertsAction(
      IDLE,
      form([
        ['botName', 'Ops'],
        ['botAvatarUrl', 'http://x/y.png'],
      ]),
    );
    expect(refused.fieldErrors?.botAvatarUrl).toBe(AVATAR_FORMAT);
    expect(api.updateAlertSettings).toHaveBeenCalledTimes(1);
  });

  it("the test action reports success and Discord's answer", async () => {
    api.sendTestAlert.mockResolvedValueOnce({ ok: true, error: null });
    await expect(sendTestAlertAction()).resolves.toEqual(ok(TEST_SENT));
    api.sendTestAlert.mockResolvedValueOnce({ ok: false, error: 'Discord answered 404.' });
    await expect(sendTestAlertAction()).resolves.toEqual(fail('Discord answered 404.'));
  });

  it('an API refusal becomes one sentence', async () => {
    api.updateAlertSettings.mockRejectedValueOnce(new ApiError(403, 'x', undefined));
    const state = await saveAlertsAction(IDLE, form([['botName', 'Ops'], ...everyRule]));
    expect(state).toEqual(
      fail("You don't have permission to change alert settings.", {
        botName: 'Ops',
        botAvatarUrl: '',
        on: ALERT_RULES.join(','),
        removeWebhook: '',
      }),
    );

    api.sendTestAlert.mockRejectedValueOnce(
      new ApiError(503, 'x', {
        error: { code: 'unavailable', message: 'down', correlationId: 'c-1' },
      }),
    );
    await expect(sendTestAlertAction()).resolves.toEqual(fail('down'));
  });

  it('a subsidiary refusal shows its own sentence; any other 403 keeps the permission text', async () => {
    const refusal = (message: string) =>
      new ApiError(403, 'x', {
        error: { code: 'forbidden', message, correlationId: 'c-1', reason: 'no_permission' },
      });
    const fields = {
      botName: 'Ops',
      botAvatarUrl: '',
      on: ALERT_RULES.join(','),
      removeWebhook: '',
    };

    api.updateAlertSettings.mockRejectedValueOnce(refusal(MAIN_COMPANY_ONLY));
    await expect(saveAlertsAction(IDLE, form([['botName', 'Ops'], ...everyRule]))).resolves.toEqual(
      fail(MAIN_COMPANY_ONLY, fields),
    );

    api.updateAlertSettings.mockRejectedValueOnce(refusal('Some other refusal.'));
    await expect(saveAlertsAction(IDLE, form([['botName', 'Ops'], ...everyRule]))).resolves.toEqual(
      fail("You don't have permission to change alert settings.", fields),
    );
  });
});
