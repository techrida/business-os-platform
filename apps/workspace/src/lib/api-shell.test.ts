import { afterEach, describe, expect, it, vi } from 'vitest';

import { json, meAs, stubApi, stubApiEnv } from '@/test/api-fetch-stub';

import { readShell } from './api-shell';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

let token = 0;
/** A new token per case: outside a render pass `cache` remembers nothing, but a fresh key keeps that out of play. */
const fresh = () => `eyJ.shell-${++token}.sig`;

describe('readShell', () => {
  it('reads /v1/shell once and drops a grant this build does not know', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const finance = meAs('finance');
    const fetchMock = stubApi(() => ({
      '/v1/shell': {
        me: {
          ...finance,
          permissions: [
            ...(finance.permissions ?? []),
            { permission: 'future.thing', scope: 'all' },
          ],
        },
        branding: { displayName: 'Acme', logo: null },
        display: null,
      },
    }));

    const read = await readShell(fresh());

    expect(read.kind).toBe('ok');
    if (read.kind !== 'ok') return;
    expect(read.shell.me.permissions?.map((g) => g.permission)).not.toContain('future.thing');
    expect(read.shell.me.permissions).toEqual(finance.permissions);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(new URL(fetchMock.mock.calls[0]?.[0] as string).pathname).toBe('/v1/shell');
  });

  it.each([
    ['404', () => Promise.resolve(json(404, { error: { code: 'not_found' } })), 'missing'],
    ['403', () => Promise.resolve(json(403, { error: { code: 'forbidden' } })), 'failed'],
    ['500', () => Promise.resolve(json(500, { error: { code: 'internal' } })), 'failed'],
    ['200 with {}', () => Promise.resolve(json(200, {})), 'failed'],
    ['a network error', () => Promise.reject(new TypeError('fetch failed')), 'failed'],
  ] as const)(
    'reports missing on 404 and failed on anything else (%s)',
    async (_label, answer, kind) => {
      stubApiEnv();
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(answer));

      await expect(readShell(fresh())).resolves.toEqual({ kind });
    },
  );
});
