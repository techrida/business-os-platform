import type {
  PerformanceCycleStatus,
  PerformanceGoalStatus,
  PerformancePartKind,
  PerformanceQuestionKind,
  PerformanceReviewStatus,
  PerformanceTemplateDto,
  PerformanceTemplateVersionStatus,
} from '@bos/contracts';

// Labels of performance templates, cycles and reviews (P7 unit H24). Cycle phases and `finalised: 'Final'` follow
// plan names/people/ui.md; H25's browser check reads the two "submitted" review badges.

export const PERFORMANCE_CYCLE_STATUS_LABELS: Readonly<Record<PerformanceCycleStatus, string>> = {
  draft: 'Draft',
  self_review: 'Self-review',
  manager_review: 'Manager review',
  moderation: 'Moderation',
  released: 'Released',
  closed: 'Closed',
  discarded: 'Discarded',
};
/** Badge tones of the cycle phases: the three working phases are `info`, the finished ones `success`. */
export const PERFORMANCE_CYCLE_STATUS_TONES: Readonly<
  Record<PerformanceCycleStatus, 'neutral' | 'info' | 'success' | 'disabled'>
> = {
  draft: 'neutral',
  self_review: 'info',
  manager_review: 'info',
  moderation: 'info',
  released: 'success',
  closed: 'success',
  discarded: 'disabled',
};
export const PERFORMANCE_REVIEW_STATUS_LABELS: Readonly<Record<PerformanceReviewStatus, string>> = {
  not_started: 'Not started',
  self_submitted: 'Self-review submitted',
  manager_submitted: 'Manager evaluation submitted',
  moderated: 'Moderated',
  released: 'Released',
  acknowledged: 'Acknowledged',
  finalised: 'Final',
};
export const PERFORMANCE_TEMPLATE_VERSION_STATUS_LABELS: Readonly<
  Record<PerformanceTemplateVersionStatus, string>
> = { draft: 'Draft', published: 'Published' };
export const PERFORMANCE_QUESTION_KIND_LABELS: Readonly<Record<PerformanceQuestionKind, string>> = {
  rating: 'Rating',
  text: 'Text',
};
export const PERFORMANCE_ANSWERED_BY_LABELS: Readonly<
  Record<'self' | 'manager' | 'pm_feedback', string>
> = {
  self: 'Self-review',
  manager: 'Manager evaluation',
  pm_feedback: 'Project manager feedback',
};
export const PERFORMANCE_PART_KIND_LABELS: Readonly<Record<PerformancePartKind, string>> = {
  self: 'Self-review',
  manager: 'Manager evaluation',
  pm_feedback: 'Project manager feedback',
  addendum: 'Addendum',
};
export const NEXT_PHASE_CONFIRM: Readonly<Partial<Record<PerformanceCycleStatus, string>>> = {
  self_review: 'Move to manager review? Managers are told to write their evaluations.',
  manager_review: 'Move to moderation? Managers can no longer be reminded by this cycle.',
  moderation: 'Release all moderated reviews? Employees can then read them.',
};

// Labels of the review screens (P7 unit H25; names from section 9b).
export const REVIEW_STATUS_LABELS: Record<PerformanceReviewStatus, string> = {
  not_started: 'Not started',
  self_submitted: 'Self-review submitted',
  manager_submitted: 'Manager evaluation submitted',
  moderated: 'Moderated',
  released: 'Released',
  acknowledged: 'Acknowledged',
  finalised: 'Final',
};
export const PART_KIND_HEADINGS: Record<PerformancePartKind, string> = {
  self: 'Self-review',
  manager: 'Manager evaluation',
  pm_feedback: 'Project manager feedback',
  addendum: 'Addendum',
};
export const GOAL_STATUS_LABELS: Record<PerformanceGoalStatus, string> = {
  proposed: 'Proposed',
  agreed: 'Agreed',
  dropped: 'Dropped',
};

export const MODERATION_LABELS = {
  managerRating: 'Manager rating',
  finalRating: 'Final rating',
  moderationNote: 'Moderation note',
  comment: 'Comment',
  disagree: 'I disagree with this review',
  reason: 'Reason',
  note: 'Note',
  releasedOn: 'Released on',
  acknowledgedOn: 'Acknowledged on',
  disagrees: 'Employee disagrees',
  finalisedOn: 'Finalised on',
  fingerprint: 'Content fingerprint (SHA-256)',
} as const;

/** The choices of a cycle's template version: every published version of an active template, newest first. */
export function templateVersionOptions(
  templates: readonly PerformanceTemplateDto[],
): { id: string; label: string }[] {
  return templates
    .filter((t) => t.status === 'active')
    .flatMap((t) =>
      t.versions
        .filter((v) => v.status === 'published')
        .map((v) => ({
          id: v.id,
          label: `${t.name} · version ${v.versionNo}`,
          at: v.publishedAt ?? '',
        })),
    )
    .sort((a, b) => b.at.localeCompare(a.at))
    .map(({ id, label }) => ({ id, label }));
}
