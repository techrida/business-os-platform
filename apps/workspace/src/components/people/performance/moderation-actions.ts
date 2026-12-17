import type { PerformanceReviewDto } from '@bos/contracts';

export interface ModerationActions {
  moderate: boolean;
  release: boolean;
  acknowledge: boolean;
  finalise: boolean;
  finaliseNeedsReason: boolean;
  addendum: boolean;
}

export function moderationActionsFor(
  review: PerformanceReviewDto,
  viewerEmployeeId: string | null,
  canManage: boolean,
): ModerationActions {
  const phase = review.cycleStatus === 'moderation' || review.cycleStatus === 'released';
  return {
    moderate: canManage && review.status === 'manager_submitted' && phase,
    release: canManage && review.status === 'moderated' && phase,
    acknowledge:
      viewerEmployeeId !== null &&
      viewerEmployeeId === review.employee.id &&
      review.status === 'released',
    finalise: canManage && (review.status === 'released' || review.status === 'acknowledged'),
    finaliseNeedsReason: review.status === 'released',
    addendum:
      canManage &&
      viewerEmployeeId !== null &&
      ['released', 'acknowledged', 'finalised'].includes(review.status),
  };
}
