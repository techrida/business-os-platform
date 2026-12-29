import 'server-only';

import { ApiError } from './api';
import { getPortalKybStatus } from './api.billing';
import type { Session } from './session';

/**
 * Whether the caller's company is KYB-verified, for the payment pages. Null when the read fails: the pages keep
 * showing the form and the API still refuses an unverified submit. A 401 is thrown for the page to send to sign in.
 */
export async function readPortalKybVerified(
  session: Pick<Session, 'accessToken'>,
): Promise<boolean | null> {
  try {
    return (await getPortalKybStatus(session)).verified;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) throw err;
    return null;
  }
}
