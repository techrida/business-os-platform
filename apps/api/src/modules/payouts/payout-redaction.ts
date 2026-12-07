// Who may see a payout (P7 unit F11). Every payout read of this module passes through redactPayout. Closed by
// default: a payee kind without a branch here is hidden from everyone (F16 and F32 add theirs).
import type { PayoutLineSourceKind, PayoutPayeeKind } from '@bos/contracts';

import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';

/**
 * `principal` undefined is a server-side read through PayoutReadService (the calling lane checks its own
 * permission). `lineSourceKinds` is not read by the vendor branch; F32 needs it.
 */
export function redactPayout<T extends { payeeKind: PayoutPayeeKind }>(
  principal: Principal | undefined,
  payout: T,
  lineSourceKinds: readonly PayoutLineSourceKind[],
): T | null {
  void lineSourceKinds;
  if (payout.payeeKind !== 'vendor') return null;
  if (principal === undefined) return payout;
  return can(principal, 'payables.payout.record').allowed ||
    can(principal, 'payables.payout.confirm').allowed
    ? payout
    : null;
}
