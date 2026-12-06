import 'server-only';

import type { ShellResponse } from '@bos/contracts';
import { cache } from 'react';

import { ApiError, getShell } from './api';

export type ShellRead =
  | { kind: 'ok'; shell: ShellResponse }
  /** The API has no `GET /v1/shell` (it is older than this build): use the three older reads. */
  | { kind: 'missing' }
  /** The read failed for any other reason: the caller uses its "could not read" answer. */
  | { kind: 'failed' };

/** One `GET /v1/shell` per render pass, keyed on the access token. Never throws. */
export const readShell: (accessToken: string) => Promise<ShellRead> = cache(
  async (accessToken: string): Promise<ShellRead> => {
    try {
      return { kind: 'ok', shell: await getShell({ accessToken }) };
    } catch (err) {
      // Only a 404 falls back: a timed-out call already took 15 s, and a second read after it would double the wait.
      if (err instanceof ApiError && err.status === 404) return { kind: 'missing' };
      return { kind: 'failed' };
    }
  },
);
