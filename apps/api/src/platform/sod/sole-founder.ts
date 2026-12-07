// R-66 (LOG-D21.b): in an entity whose only present member is the Founder, the Founder may approve what was made
// there. "Present" and "member" are the small-team rule's (API/platform/authz/sole-eligible.ts).
import {
  type EligibilityCandidateSource,
  isPresent,
  sqlCandidateSource,
} from '../authz/sole-eligible';
import type { DbTransaction } from '../db/db.module';
import type { TxScope } from '../db/tx';

/** The Founder's user id when they are the only present member of scope.organizationId; else null. */
export async function soleFounderOf(
  tx: DbTransaction,
  scope: TxScope,
  source: EligibilityCandidateSource = sqlCandidateSource,
): Promise<string | null> {
  const members = (await source.candidates(tx, scope)).filter(
    (c) => isPresent(c) && c.membership !== null,
  );
  if (members.length !== 1) return null;
  const only = members[0]!;
  // Narrowed by the membership, as sole-eligible.ts does for an entity-scoped step.
  const allowed = only.membership!.roleKeys;
  const roles = allowed === null ? only.roles : only.roles.filter((r) => allowed.includes(r));
  return roles.includes('founder') ? only.userId : null;
}

/** The SoD list without the sole Founder; a copy of the list when there is none. */
export function withoutSoleFounder(
  sodUserIds: readonly string[],
  soleFounder: string | null,
): string[] {
  return soleFounder === null
    ? [...sodUserIds]
    : sodUserIds.filter((id) => id.toLowerCase() !== soleFounder.toLowerCase());
}
