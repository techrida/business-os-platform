import { ALERT_RULE_LABELS, ALERT_RULES } from '@bos/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError, apiFetch } from './api';
import { getAlertSettings, sendTestAlert, updateAlertSettings } from './api-alerts';
import type { Session } from './session';

vi.mock('server-only', () => ({}));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: vi.fn(),
}));

const session = { roles: ['founder'] } as Session;

const settings = {
  webhookSet: false,
  webhookSource: 'none',
  botName: 'Business OS',
  botNameShown: 'Acme OS Bot',
  botAvatarUrl: '',
  botAvatarShown: null,
  mutedRules: [],
  rules: ALERT_RULES.map((key) => ({ key, label: ALERT_RULE_LABELS[key] })),
};

const reply = (body: unknown, status = 200) =>
  vi
    .mocked(apiFetch)
    .mockImplementation(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

beforeEach(() => vi.clearAllMocks());

describe('calls the three alert routes and refuses a drifting answer', () => {
  it('GET /v1/admin/alerts returns the parsed settings', async () => {
    reply(settings);
    await expect(getAlertSettings(session)).resolves.toEqual(settings);
    expect(apiFetch).toHaveBeenCalledWith(session, '/v1/admin/alerts', { method: 'GET' });
  });

  it('PUT sends the body as JSON', async () => {
    reply({ ...settings, botName: 'Ops' });
    await updateAlertSettings(session, { botName: 'Ops' });
    expect(apiFetch).toHaveBeenCalledWith(session, '/v1/admin/alerts', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: '{"botName":"Ops"}',
    });
  });

  it('POST /v1/admin/alerts/test sends a test alert', async () => {
    reply({ ok: true, error: null });
    await expect(sendTestAlert(session)).resolves.toEqual({ ok: true, error: null });
    expect(apiFetch).toHaveBeenCalledWith(session, '/v1/admin/alerts/test', { method: 'POST' });
  });

  it('a drifting answer is a 502', async () => {
    reply({ webhookSet: 'yes' });
    const error: unknown = await getAlertSettings(session).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 502 });
  });
});
