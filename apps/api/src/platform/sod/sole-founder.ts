// R-66 (LOG-D21.b): in an entity whose only present member is the Founder, the Founder may approve what was made
// there. "Present" and "member" are the small-team rule's (API/platform/authz/sole-eligible.ts).
import { type EligibilityCandidateSource, sqlCandidateSource } from '../authz/sole-eligible';
import type { DbTransaction } from '../db/db.module';
import type { TxScope } from '../db/tx';

/** The Founder's user id when they are the only present member of scope.organizationId; else null. */
export function soleFounderOf(
  _tx: DbTransaction,
  _scope: TxScope,
  _source: EligibilityCandidateSource = sqlCandidateSource,
): Promise<string | null> {
  return Promise.reject(new Error('not implemented'));
}

/** The SoD list without the sole Founder; a copy of the list when there is none. */
export function withoutSoleFounder(
  _sodUserIds: readonly string[],
  _soleFounder: string | null,
): string[] {
  throw new Error('not implemented');
}
