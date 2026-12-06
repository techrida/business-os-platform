import type { VerificationPartyKind } from '@bos/contracts';

import type { RawParams } from '@/lib/list-params';
import type { Session } from '@/lib/session';

export interface VerificationQueueOptions {
  /** The address the list is drawn on; every link the list builds starts with it. */
  basePath: '/verification' | '/customers/verification' | '/vendors/verification';
  /** Limits the list to one kind of party. Absent: every case, as `/verification` shows today. */
  partyKind?: VerificationPartyKind;
}

/** The filter bar, count, states and table of the verification list. A function, not a component: the page awaits it. */
export function renderVerificationQueue(
  _session: Session,
  _params: RawParams,
  _options: VerificationQueueOptions,
): Promise<React.JSX.Element> {
  throw new Error('not implemented');
}
