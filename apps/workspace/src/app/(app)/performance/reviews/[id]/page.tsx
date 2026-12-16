import type { PerformanceReviewDto } from '@bos/contracts';
import { notFound } from 'next/navigation';

import { REVIEW_STATUS_LABELS } from '@/components/people/labels/performance';
import { PeopleHubLayout } from '@/components/people/people-hub-layout';
import { GoalsEditor } from '@/components/people/performance/goals-editor';
import { InvitePmDialog } from '@/components/people/performance/invite-pm-dialog';
import { reviewActionsFor } from '@/components/people/performance/review-actions';
import { ReviewPartForm } from '@/components/people/performance/review-part-form';
import styles from '@/components/people/performance/review.module.css';
import { Badge } from '@/components/ui/badge';
import { Panel } from '@/components/ui/panel';
import { ApiError } from '@/lib/api';
import { getPerformanceReview, listReviewProjectOptions } from '@/lib/api-performance';
import { requireStaffSession } from '@/lib/bff';
import { loadPeopleViewer } from '@/lib/people-viewer.server';

export default async function PerformanceReviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string }>;
}): Promise<React.JSX.Element> {
  const { id } = await params;
  const { from } = await searchParams;
  const session = await requireStaffSession(`/performance/reviews/${id}`);
  let review: PerformanceReviewDto;
  try {
    review = await getPerformanceReview(session, id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
  const viewer = await loadPeopleViewer(session);
  const readsAll = viewer.grants.get('performance.read') === 'all';
  const canManage = viewer.grants.has('performance.manage');
  const actions = reviewActionsFor(review, viewer.employeeId, canManage, readsAll);
  const options = actions.canInvite ? await listReviewProjectOptions(session, id) : [];

  const activeHref = from === 'team' ? '/performance/team' : '/performance';
  const selfPart = review.parts.find((part) => part.partKind === 'self');
  const managerPart = review.parts.find((part) => part.partKind === 'manager');
  const pmParts = review.parts.filter((part) => part.partKind === 'pm_feedback');
  const addendumParts = review.parts.filter((part) => part.partKind === 'addendum');
  const viewerIsEmployee = viewer.employeeId === review.employee.id;
  const viewerIsManager =
    viewer.employeeId !== null && viewer.employeeId === review.manager?.id;
  const showGoals =
    review.spec.goalsEnabled &&
    (viewerIsEmployee || viewerIsManager || readsAll || review.goals.length > 0);

  return (
    <PeopleHubLayout
      hub="performance"
      title={`Review: ${review.employee.displayName}, ${review.cycleName}`}
      activeHref={activeHref}
      viewer={viewer}
      actions={<Badge>{REVIEW_STATUS_LABELS[review.status]}</Badge>}
    >
      <div className={styles.parts}>
        <Panel title="Self-review">
          {actions.selfForm ? (
            <ReviewPartForm
              reviewId={id}
              kind="self"
              spec={review.spec}
              part={selfPart ?? null}
              editable
            />
          ) : selfPart !== undefined ? (
            <ReviewPartForm
              reviewId={id}
              kind="self"
              spec={review.spec}
              part={selfPart}
              editable={false}
            />
          ) : (
            'Not written yet.'
          )}
        </Panel>
        <Panel
          title="Manager evaluation"
          actions={
            actions.canInvite ? <InvitePmDialog reviewId={id} options={options} /> : undefined
          }
        >
          {actions.managerForm ? (
            <ReviewPartForm
              reviewId={id}
              kind="manager"
              spec={review.spec}
              part={managerPart ?? null}
              managerRating={review.managerRating ?? null}
              editable
            />
          ) : managerPart !== undefined ? (
            <ReviewPartForm
              reviewId={id}
              kind="manager"
              spec={review.spec}
              part={managerPart}
              managerRating={review.managerRating ?? null}
              editable={false}
            />
          ) : viewerIsEmployee ? (
            'Not released yet.'
          ) : (
            'Not written yet.'
          )}
        </Panel>
        {pmParts.map((part) => (
          <Panel
            key={part.id}
            title={`Project manager feedback: ${part.projectName ?? ''}`}
          >
            <ReviewPartForm
              reviewId={id}
              kind="pm_feedback"
              spec={review.spec}
              part={part}
              editable={actions.pmFormProjectIds.includes(part.projectId ?? '')}
            />
          </Panel>
        ))}
        {addendumParts.map((part) => (
          <Panel key={part.id} title="Addendum">
            <ReviewPartForm
              reviewId={id}
              kind={part.partKind}
              spec={review.spec}
              part={part}
              editable={false}
            />
          </Panel>
        ))}
        {showGoals ? (
          <Panel title="Goals">
            <GoalsEditor
              key={review.version}
              reviewId={id}
              reviewVersion={review.version}
              goals={review.goals}
              role={actions.goalsRole}
              ratingScale={review.spec.ratingScale}
            />
          </Panel>
        ) : null}
      </div>
    </PeopleHubLayout>
  );
}
