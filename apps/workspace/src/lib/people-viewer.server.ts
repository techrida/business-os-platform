import 'server-only';

import { ApiError } from '@/lib/api';
import { getMyEmployee } from '@/lib/api-employees';
import { getGrants } from '@/lib/grants';
import type { PeopleViewer } from '@/lib/people-hubs';
import type { Session } from '@/lib/session';

/** The People hubs' viewer: the caller's grants and their own employee row in the acting entity, if any. */
export async function loadPeopleViewer(session: Session): Promise<PeopleViewer> {
  const [grants, mine] = await Promise.all([
    getGrants(session),
    getMyEmployee(session).catch((error: unknown) => {
      // A portal caller (403) or no record route answer (404) is a viewer with no employee row.
      if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return null;
      throw error;
    }),
  ]);
  return {
    grants,
    employeeId: mine?.employee?.id ?? null,
    directReportCount: mine?.directReportCount ?? 0,
  };
}
