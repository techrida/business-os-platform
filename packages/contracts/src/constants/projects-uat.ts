// Moved from `projects/uat.ts` so client files can read them without the zod schemas; that file re-exports them.
import type { UatObservationDto } from '../projects/uat.js';

/**
 * Whether any critical observation still blocks closure and billing: one that is open, or marked waived without
 * naming the approval of its waiver. The database lets an observation be waived only by an approved waiver of its
 * session that lists it (uat_observations_waiver), so a waived row read from it always names one.
 */
export function hasBlockingObservation(
  observations: readonly Pick<
    UatObservationDto,
    'severity' | 'status' | 'waiverApprovalRequestId'
  >[],
): boolean {
  return observations.some(
    (o) =>
      o.severity === 'critical' &&
      (o.status === 'open' || (o.status === 'waived' && o.waiverApprovalRequestId === null)),
  );
}
