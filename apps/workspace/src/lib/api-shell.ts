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
    throw new Error('not implemented');
  },
);
