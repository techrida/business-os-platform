import type { PerformanceReviewDto } from '@bos/contracts';

// Which forms the review page draws (P7 unit H25; section 9c). Mirrors the API's tables A, B and C without the
// date rule: the API refuses an early manager submit with its own message.

export interface ReviewActions {
  selfForm: boolean;
  managerForm: boolean;
  /** Project ids of the viewer's own draft feedback parts that may be written now. */
  pmFormProjectIds: string[];
  goalsRole: 'employee' | 'manager' | null;
  canInvite: boolean;
}

export function reviewActionsFor(
  review: PerformanceReviewDto,
  viewerEmployeeId: string | null,
  canManage: boolean,
  readsAll: boolean,
): ReviewActions {
  const open =
    review.status === 'not_started' ||
    review.status === 'self_submitted' ||
    review.status === 'manager_submitted';
  const writing = review.cycleStatus === 'self_review' || review.cycleStatus === 'manager_review';
  const feedback = writing || review.cycleStatus === 'moderation';
  const selfPart = review.parts.find((part) => part.partKind === 'self');
  const managerPart = review.parts.find((part) => part.partKind === 'manager');
  const isEmployee = viewerEmployeeId !== null && viewerEmployeeId === review.employee.id;
  const isReviewManager =
    viewerEmployeeId !== null && viewerEmployeeId === review.manager?.id;

  const selfForm =
    isEmployee && review.status === 'not_started' && writing && selfPart?.status !== 'submitted';

  const managerForm =
    (isReviewManager ||
      (review.manager === null &&
        canManage &&
        readsAll &&
        viewerEmployeeId !== null &&
        viewerEmployeeId !== review.employee.id)) &&
    (review.status === 'not_started' || review.status === 'self_submitted') &&
    writing &&
    (managerPart === undefined ||
      (managerPart.status === 'draft' && managerPart.author.id === viewerEmployeeId));

  const pmFormProjectIds =
    open && feedback
      ? review.parts
          .filter(
            (part) =>
              part.partKind === 'pm_feedback' &&
              part.author.id === viewerEmployeeId &&
              part.status === 'draft',
          )
          .flatMap((part) => (part.projectId === null ? [] : [part.projectId]))
      : [];

  const goalsRole: ReviewActions['goalsRole'] =
    review.spec.goalsEnabled && writing
      ? isEmployee && review.status === 'not_started'
        ? 'employee'
        : isReviewManager &&
            (review.status === 'not_started' || review.status === 'self_submitted')
          ? 'manager'
          : null
      : null;

  const canInvite = (isReviewManager || canManage) && open && feedback;

  return { selfForm, managerForm, pmFormProjectIds, goalsRole, canInvite };
}
