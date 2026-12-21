import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import type { ReviewHashInput } from './review-hash.js';
import { normaliseReviewHashInput, reviewContentSha256 } from './review-hash.js';
import { canonicalJson } from '../../../platform/hashing/canonical-json.js';

describe('performance review content hash', () => {
  it('R1 the content hash is the canonical JSON of the sorted input', () => {
    const input: ReviewHashInput = {
      review: {
        id: 'review-1',
        cycleId: 'cycle-1',
        employeeId: 'employee-1',
        managerEmployeeId: 'employee-2',
        managerRating: '4.00',
        finalRating: '4.00',
        moderationNote: 'Calibrated against the team',
        moderatedAt: '2026-12-20T05:00:00.000Z',
        releasedAt: '2026-12-20T05:30:00.000Z',
        acknowledgedAt: '2026-12-20T06:00:00.000Z',
        acknowledgementComment: null,
        employeeDisagrees: false,
        finaliseReason: 'Employee reviewed the result',
      },
      parts: [
        {
          id: 'p2',
          partKind: 'manager',
          authorEmployeeId: 'employee-2',
          projectId: null,
          answers: {
            overall_rating: { rating: 4, text: null },
            highlights: { rating: null, text: 'Led a successful launch' },
          },
          submittedAt: '2026-12-19T05:00:00.000Z',
        },
        {
          id: 'p1',
          partKind: 'self',
          authorEmployeeId: 'employee-1',
          projectId: null,
          answers: {
            overall_rating: { rating: 3, text: null },
            highlights: { rating: null, text: 'Completed the launch plan' },
          },
          submittedAt: '2026-12-18T05:00:00.000Z',
        },
      ],
      goals: [
        {
          id: 'g1',
          title: 'Ship the intake form',
          measure: 'Production usage',
          target: '100 teams',
          weight: '25.00',
          status: 'agreed',
          selfScore: '4.00',
          managerScore: '4.00',
          sortOrder: 0,
        },
      ],
    };
    const original = structuredClone(input);
    const normalised = normaliseReviewHashInput(input);

    expect(normalised.parts.map((part) => part.id)).toEqual(['p1', 'p2']);
    expect(normalised.goals.map((goal) => goal.id)).toEqual(['g1']);
    const hash = reviewContentSha256(input);
    expect(hash).toBe(
      createHash('sha256')
        .update(canonicalJson(normaliseReviewHashInput(input)), 'utf8')
        .digest('hex'),
    );
    expect(hash).toMatch(/^[0-9a-f]{64}$/);

    const swapped: ReviewHashInput = { ...input, parts: [...input.parts].reverse() };
    expect(reviewContentSha256(swapped)).toBe(hash);

    const changed: ReviewHashInput = structuredClone(input);
    const selfPart = changed.parts.find((part) => part.id === 'p1');
    if (selfPart?.answers === null || selfPart?.answers === undefined) {
      throw new Error('self part answers are required by this fixture');
    }
    selfPart.answers.highlights!.text = 'Completed the revised launch plan';
    expect(reviewContentSha256(changed)).not.toBe(hash);
    expect(input).toEqual(original);

    const emptyCollections: ReviewHashInput = { ...input, parts: [], goals: [] };
    expect(normaliseReviewHashInput(emptyCollections)).toEqual(emptyCollections);
  });
});
