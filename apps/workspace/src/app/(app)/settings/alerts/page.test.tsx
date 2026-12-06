import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ALERT_RULE_LABELS, ALERT_RULES, type AlertSettingsDto } from '@bos/contracts';

import type { Session } from '@/lib/session';

import {
  DESTINATION_ENVIRONMENT,
  DESTINATION_NONE,
  TEST_LABEL,
  TEST_NEEDS_WEBHOOK,
  WEBHOOK_EMPTY_HINT,
  WEBHOOK_REMOVE_LABEL,
} from './copy';

// Settings > Alerts: the webhook is write-only (never shown), the page says where alerts go, and there is one
// switch per alert rule.

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  usePathname: () => '/settings/alerts',
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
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

const { default: AlertsPage } = await import('./page');
const { ApiError } = await import('@/lib/api');

const defaults: AlertSettingsDto = {
  webhookSet: false,
  webhookSource: 'none',
  botName: 'Business OS',
  botNameShown: 'Acme OS Bot',
  botAvatarUrl: '',
  botAvatarShown: null,
  mutedRules: [],
  rules: ALERT_RULES.map((key) => ({ key, label: ALERT_RULE_LABELS[key] })),
};

const render = async () => renderToStaticMarkup((await AlertsPage()) as ReactElement);
const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&gt;/g, '>');

/** The opening tag of the checkbox button that posts `value`. */
function checkbox(html: string, value: string): string {
  const tag = html.match(new RegExp(`<button[^>]*role="checkbox"[^>]*value="${value}"[^>]*>`));
  if (tag === null) throw new Error(`no checkbox for ${value}`);
  return tag[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  getSession.mockResolvedValue({
    accessToken: 't',
    orgKind: 'staff',
    roles: ['founder'],
  } as Session);
  getMe.mockResolvedValue({ permissions: [{ permission: 'admin.alerts.write', scope: 'all' }] });
  api.getAlertSettings.mockResolvedValue(defaults);
});

describe('the alerts page', () => {
  it('with no webhook: empty password field, hint, no Remove, no test button', async () => {
    const html = await render();
    expect(text(html)).toContain('Alerts');
    expect(text(html)).toContain('Discord webhook');
    expect(text(html)).toContain(WEBHOOK_EMPTY_HINT);
    expect(text(html)).toContain(TEST_NEEDS_WEBHOOK);
    expect(html).toContain('type="password"');
    expect(text(html)).not.toContain(WEBHOOK_REMOVE_LABEL);
    expect(text(html)).not.toContain(TEST_LABEL);
  });

  it('with a webhook: the notice, Remove and the test button, and no address anywhere', async () => {
    api.getAlertSettings.mockResolvedValue({
      ...defaults,
      webhookSet: true,
      webhookSource: 'settings',
      botAvatarUrl: '',
      botAvatarShown: null,
    });
    const html = await render();
    expect(text(html)).toContain('A webhook is saved. Enter a new one to replace it.');
    expect(text(html)).toContain(WEBHOOK_REMOVE_LABEL);
    expect(text(html)).toContain('Send test alert');
    expect(html).not.toContain('https://');
    expect(html.toLowerCase()).not.toContain('discord.com');
  });

  it('a failed read shows the error, never the form', async () => {
    api.getAlertSettings.mockRejectedValue(new ApiError(500, 'x', undefined));
    const html = await render();
    expect(text(html)).toContain(
      'The platform API did not answer as expected. Try again in a moment.',
    );
    expect(text(html)).not.toContain('Discord webhook');
  });

  it('one switch per rule, ticked unless muted', async () => {
    api.getAlertSettings.mockResolvedValue({ ...defaults, mutedRules: ['queue.failed'] });
    const html = await render();
    for (const rule of defaults.rules) expect(text(html)).toContain(rule.label);
    expect(checkbox(html, 'queue.failed')).toContain('aria-checked="false"');
    expect(checkbox(html, 'queue.backlog')).toContain('aria-checked="true"');
  });

  it('says where alerts go', async () => {
    api.getAlertSettings.mockResolvedValue({
      ...defaults,
      webhookSource: 'environment',
      webhookSet: false,
    });
    const env = text(await render());
    expect(env).toContain(DESTINATION_ENVIRONMENT);
    expect(env).toContain('Send test alert');

    api.getAlertSettings.mockResolvedValue(defaults);
    const none = text(await render());
    expect(none).toContain(DESTINATION_NONE);
    expect(none).toContain(TEST_NEEDS_WEBHOOK);
    expect(none).toContain('Discord shows: Acme OS Bot');
  });
});
