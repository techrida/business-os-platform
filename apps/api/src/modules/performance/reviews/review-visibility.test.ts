import { describe, expect, it } from 'vitest';

import {
  canReadReview,
  seesAttachments,
  seesGoals,
  seesManagerScores,
  seesRatings,
  visiblePartsFor,
  type ReviewViewer,
  type VisiblePartInput,
} from './review-visibility';

interface NamedPart extends VisiblePartInput {
  id: string;
}

const PARTS: readonly NamedPart[] = [
  { id: 'self-draft', partKind: 'self', status: 'draft', authorEmployeeId: 'emp-1' },
  { id: 'self-sub', partKind: 'self', status: 'submitted', authorEmployeeId: 'emp-1' },
  { id: 'mgr', partKind: 'manager', status: 'submitted', authorEmployeeId: 'mgr-1' },
  { id: 'pm-p', partKind: 'pm_feedback', status: 'submitted', authorEmployeeId: 'pm-p' },
  { id: 'pm-q', partKind: 'pm_feedback', status: 'submitted', authorEmployeeId: 'pm-q' },
  { id: 'add', partKind: 'addendum', status: 'submitted', authorEmployeeId: 'hr-1' },
];

const baseViewer: ReviewViewer = {
  employeeId: null,
  isEmployee: false,
  isReviewManager: false,
  isCurrentManager: false,
  isProjectManager: false,
  readsAll: false,
  manages: false,
};

const empViewer: ReviewViewer = { ...baseViewer, employeeId: 'emp-1', isEmployee: true };
const mgrViewer: ReviewViewer = { ...baseViewer, employeeId: 'mgr-1', isReviewManager: true };
const curViewer: ReviewViewer = { ...baseViewer, employeeId: 'cur-1', isCurrentManager: true };
const pmPViewer: ReviewViewer = { ...baseViewer, employeeId: 'pm-p', isProjectManager: true };
const allViewer: ReviewViewer = {
  ...baseViewer,
  employeeId: 'hr-1',
  readsAll: true,
  manages: true,
};

describe('review-visibility', () => {
  it('R2 each viewer sees the parts of the ledger table', () => {
    expect(canReadReview(baseViewer)).toBe(false);
    expect(canReadReview(empViewer)).toBe(true);
    expect(canReadReview(mgrViewer)).toBe(true);
    expect(canReadReview(curViewer)).toBe(true);
    expect(canReadReview(pmPViewer)).toBe(true);
    expect(canReadReview(allViewer)).toBe(true);

    const ids = (v: ReviewViewer, status: 'self_submitted' | 'released') =>
      visiblePartsFor(v, status, PARTS).map((p) => p.id);

    expect(ids(empViewer, 'self_submitted')).toEqual(['self-draft', 'self-sub']);
    expect(ids(empViewer, 'released')).toEqual(['self-draft', 'self-sub', 'mgr', 'add']);

    expect(ids(mgrViewer, 'self_submitted')).toEqual(['self-sub', 'mgr', 'pm-p', 'pm-q', 'add']);
    expect(ids(curViewer, 'self_submitted')).toEqual(['self-sub', 'mgr', 'pm-p', 'pm-q', 'add']);
    expect(ids(pmPViewer, 'self_submitted')).toEqual(['pm-p']);
    expect(ids(pmPViewer, 'released')).toEqual(['pm-p']);
    expect(ids(allViewer, 'self_submitted')).toEqual(PARTS.map((p) => p.id));

    expect(seesRatings(empViewer, 'self_submitted')).toBe(false);
    expect(seesRatings(empViewer, 'released')).toBe(true);
    expect(seesRatings(pmPViewer, 'released')).toBe(false);
    expect(seesRatings(mgrViewer, 'self_submitted')).toBe(true);
    expect(seesRatings(curViewer, 'self_submitted')).toBe(true);
    expect(seesRatings(allViewer, 'self_submitted')).toBe(true);

    expect(seesManagerScores(empViewer, 'self_submitted')).toBe(false);
    expect(seesManagerScores(empViewer, 'released')).toBe(true);
    expect(seesManagerScores(pmPViewer, 'released')).toBe(false);

    expect(seesGoals(pmPViewer)).toBe(false);
    expect(seesGoals(empViewer)).toBe(true);
    expect(seesGoals(mgrViewer)).toBe(true);
    expect(seesGoals(curViewer)).toBe(true);
    expect(seesGoals(allViewer)).toBe(true);

    expect(seesAttachments(pmPViewer)).toBe(false);
    expect(seesAttachments(empViewer)).toBe(true);
  });
});
