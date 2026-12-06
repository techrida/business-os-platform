import { DEFAULT_DATE_FORMAT } from '@bos/contracts';
import { DEFAULT_NUMBER_SYSTEMS } from '@bos/locale';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ShellRead } from './api-shell';
import type { Session } from './session';

// `server-only` throws outside the react-server condition, which Vitest does not use.
vi.mock('server-only', () => ({}));
// React `cache` memoizes only inside a server render. This stand-in memoizes on the arguments, so the module plays
// one render pass; `vi.resetModules()` between cases starts a new one.
vi.mock('react', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  cache: <A extends unknown[], R>(fn: (...args: A) => R) => {
    const seen = new Map<string, R>();
    return (...args: A): R => {
      const key = JSON.stringify(args);
      if (!seen.has(key)) seen.set(key, fn(...args));
      return seen.get(key) as R;
    };
  },
}));
const sessions = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock('./session', () => ({ getSession: sessions.getSession }));
const shell = vi.hoisted(() => ({ readShell: vi.fn() }));
vi.mock('./api-shell', () => ({ readShell: shell.readShell }));
const api = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  apiFetch: api.apiFetch,
}));

const session = { accessToken: 'eyJ.display-shell.sig', roles: ['sales'] } as Session;
const settings = {
  numberSystems: { NPR: 'international', INR: 'south_asian', USD: 'south_asian' },
  dateFormat: 'dd MMM yyyy',
  sellerContact: {
    phones: ['+977 1 5550100'],
    email: 'accounts@acme.test',
    signatoryName: 'Amanda Rai',
    signatoryTitle: 'Director',
  },
};
const defaults = {
  numberSystems: DEFAULT_NUMBER_SYSTEMS,
  dateFormat: DEFAULT_DATE_FORMAT,
  sellerContact: null,
};
const ok = (display: unknown): ShellRead =>
  ({ kind: 'ok', shell: { display } }) as unknown as ShellRead;

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  sessions.getSession.mockResolvedValue(session);
});

/** `getDisplaySettings` from a fresh module: a new render pass. */
async function readInNewPass() {
  const { getDisplaySettings } = await import('./display-settings');
  return getDisplaySettings();
}

describe('getDisplaySettings inside a render', () => {
  it.each([
    ['ok with a valid display', ok(settings), settings, 0],
    ['ok with display null', ok(null), defaults, 0],
    ['failed', { kind: 'failed' } satisfies ShellRead, defaults, 0],
    ['missing', { kind: 'missing' } satisfies ShellRead, settings, 1],
  ] as const)(
    'takes the settings from the shell read inside a render, the defaults when it failed, and the old read when the route is missing (%s)',
    async (_label, read, expected, oldReads) => {
      shell.readShell.mockResolvedValue(read);
      api.apiFetch.mockResolvedValue(Response.json(settings));

      expect(await readInNewPass()).toEqual(expected);
      expect(shell.readShell).toHaveBeenCalledWith(session.accessToken);
      expect(api.apiFetch).toHaveBeenCalledTimes(oldReads);
      if (oldReads > 0) {
        expect(api.apiFetch).toHaveBeenCalledWith(session, '/v1/settings/display', undefined);
      }
    },
  );
});
