import type { PerformanceReviewDto } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { moderationActionsFor } from './moderation-actions';

const review = (
  status: PerformanceReviewDto['status'],
  cycleStatus: PerformanceReviewDto['cycleStatus'] = 'moderation',
) =>
  ({
    id: 'review',
    employee: { id: 'employee' },
    status,
    cycleStatus,
  }) as PerformanceReviewDto;

describe('moderationActionsFor', () => {
  it('offers moderation and release to managers only in moderation phases', () => {
    expect(moderationActionsFor(review('manager_submitted'), 'hr', true).moderate).toBe(true);
    expect(moderationActionsFor(review('moderated', 'released'), 'hr', true).release).toBe(true);
    expect(moderationActionsFor(review('moderated', 'closed'), 'hr', true).release).toBe(false);
    expect(moderationActionsFor(review('manager_submitted'), 'employee', false).moderate).toBe(
      false,
    );
  });

  it('offers acknowledgement to the employee and freezes addendum controls to managers', () => {
    expect(moderationActionsFor(review('released'), 'employee', false).acknowledge).toBe(true);
    expect(moderationActionsFor(review('finalised'), 'hr', true).addendum).toBe(true);
    expect(moderationActionsFor(review('finalised'), 'employee', false).addendum).toBe(false);
    expect(moderationActionsFor(review('released'), 'hr', true).finaliseNeedsReason).toBe(true);
  });
});
