import 'server-only';

import type { Permission } from '@bos/contracts';

import type { Session } from './session';

/**
 * The caller's live grants as a yes/no check, from the per-render `/v1/me`. Null when they cannot be known: the
 * read failed, or the answer carries no permission list. Callers then keep their older behaviour (the role default,
 * or leaving the decision to the API), so an outage hides nothing that worked before.
 */
export async function portalGrantCheck(
  _session: Pick<Session, 'accessToken'>,
): Promise<((permission: Permission) => boolean) | null> {
  throw new Error('not implemented');
}
