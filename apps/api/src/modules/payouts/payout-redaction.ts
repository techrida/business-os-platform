// Who may see a payout (P7 unit F11). Every payout read of this module passes through redactPayout. Closed by
// default: a payee kind without a branch here is hidden from everyone (F16 and F32 add theirs).
import type { Permission, PayoutLineSourceKind, PayoutPayeeKind } from '@bos/contracts';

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
  if (payout.payeeKind === 'vendor') {
    if (principal === undefined) return payout;
    return can(principal, 'payables.payout.record').allowed ||
      can(principal, 'payables.payout.confirm').allowed
      ? payout
      : null;
  }

  if (payout.payeeKind === 'employee') {
    if (principal === undefined) return payout;
    if (lineSourceKinds.length === 0) return null;
    if (
      !can(principal, 'payables.payout.record').allowed &&
      !can(principal, 'payables.payout.confirm').allowed
    ) {
      return null;
    }
    if ([...new Set(lineSourceKinds)].some((kind) => kind !== 'people_handoff')) return null;
    if (!allAccess(principal, 'expense.read')) return null;
    return payout;
  }

  if (payout.payeeKind === 'tax_authority') {
    if (principal === undefined) return payout;
    if (
      can(principal, 'payables.payout.record').allowed ||
      can(principal, 'payables.payout.confirm').allowed ||
      can(principal, 'tax.return.file').allowed ||
      can(principal, 'tax.register.read').allowed
    ) {
      return payout;
    }
    return null;
  }

  return null;
}

function allAccess(principal: Principal, permission: Permission): boolean {
  const decision = can(principal, permission);
  return decision.allowed && decision.scope === 'all';
}
