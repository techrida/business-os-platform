import 'server-only';

import type { PeopleViewer } from '@/lib/people-hubs';
import type { Session } from '@/lib/session';

/** The People hubs' viewer: the caller's grants and their own employee row in the acting entity, if any. */
export function loadPeopleViewer(session: Session): Promise<PeopleViewer> {
  throw new Error('not implemented');
}
