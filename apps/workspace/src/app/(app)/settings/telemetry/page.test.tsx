import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));
const getSession = vi.fn<() => Promise<Session | null>>();
vi.mock('@/lib/session', () => ({ getSession: () => getSession() }));
const apiFetch = vi.fn();
vi.mock('@/lib/api', async (original) => {
  const actual = await original<typeof import('@/lib/api')>();
  return {
    ...actual,
    apiFetch: (...args: unknown[]) => apiFetch(...args),
    readBody: async (res: Response) => res.json(),
  };
});

const { default: TelemetrySettingsPage } = await import('./page');

const response = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const render = async () =>
  renderToStaticMarkup((await TelemetrySettingsPage()) as ReactElement);

beforeEach(() => {
  vi.clearAllMocks();
  getSession.mockResolvedValue({
    accessToken: 't',
    orgKind: 'staff',
    roles: ['finance'],
  } as Session);
});

describe('telemetry settings page', () => {
  it('shows the loaded preference', async () => {
    apiFetch.mockResolvedValue(response(200, { optIn: false }));
    const html = await render();
    expect(html).toContain('Opt in to telemetry');
  });

  it('shows an honest error and no toggle when the preference cannot be read', async () => {
    apiFetch.mockResolvedValue(
      response(503, {
        error: { code: 'unavailable', message: 'Telemetry is unavailable', correlationId: 'c-1' },
      }),
    );
    const html = await render();
    expect(html).toContain('Telemetry is unavailable');
    expect(html).not.toContain('Opt in to telemetry');
  });

  it('refuses a malformed answer instead of showing a default state', async () => {
    apiFetch.mockResolvedValue(response(200, { somethingElse: true }));
    const html = await render();
    expect(html).not.toContain('Opt in to telemetry');
    expect(html).toMatch(/did not answer as expected|invalid/);
  });
});
