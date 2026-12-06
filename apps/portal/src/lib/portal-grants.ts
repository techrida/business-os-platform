import 'server-only';

import type { Permission } from '@bos/contracts';

import { getMe } from './api';
import type { Session } from './session';

/**
 * The caller's live grants as a yes/no check, from the per-render `/v1/me`. Null when they cannot be known: the
 * read failed, or the answer carries no permission list. Callers then keep their older behaviour (the role default,
 * or leaving the decision to the API), so an outage hides nothing that worked before.
 */
export async function portalGrantCheck(
  session: Pick<Session, 'accessToken'>,
): Promise<((permission: Permission) => boolean) | null> {
  let me;
  try {
    me = await getMe(session);
  } catch (err) {
    console.warn(
      JSON.stringify({
        event: 'portal.grants_read_failed',
        error: err instanceof Error ? err.name : 'unknown',
      }),
    );
    return null;
  }
  if (me.permissions === undefined) return null;
  const held = new Set(me.permissions.map((g) => g.permission));
  return (permission) => held.has(permission);
}
