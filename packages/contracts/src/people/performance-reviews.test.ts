import { describe, expect, it } from 'vitest';

import {
  ListPerformanceReviewsQuerySchema,
  PutReviewGoalsBodySchema,
  SaveReviewPartBodySchema,
} from './performance-reviews.js';
import { PerformanceReviewListItemDtoSchema } from './performance.js';

describe('performance-reviews contracts', () => {
  it('C1 review bodies refuse extra keys and bad shapes', () => {
    expect(PerformanceReviewListItemDtoSchema).toBeDefined();

    expect(
      SaveReviewPartBodySchema.safeParse({
        answers: { overall_rating: { rating: 3, text: null } },
        status: 'submitted',
      }).success,
    ).toBe(false);

    expect(
      SaveReviewPartBodySchema.safeParse({
        answers: { overall_rating: { rating: 3 } },
      }).success,
    ).toBe(false);

    expect(
      PutReviewGoalsBodySchema.safeParse({
        expectedVersion: 1,
        goals: Array.from({ length: 31 }, (_, i) => ({
          title: `Goal ${i + 1}`,
          status: 'proposed',
        })),
      }).success,
    ).toBe(false);

    expect(
      PutReviewGoalsBodySchema.safeParse({
        expectedVersion: 1,
        goals: [{ title: 'Goal', status: 'proposed', weight: 101 }],
      }).success,
    ).toBe(false);

    expect(
      ListPerformanceReviewsQuerySchema.safeParse({ view: 'everyone' }).success,
    ).toBe(false);

    const validSave = SaveReviewPartBodySchema.safeParse({
      expectedVersion: 1,
      answers: {
        overall_rating: { rating: 4, text: null },
        highlights: { rating: null, text: 'Shipped intake form' },
      },
      managerRating: 4.5,
    });
    expect(validSave.success).toBe(true);

    const validQuery = ListPerformanceReviewsQuerySchema.parse({
      view: 'team',
      status: 'not_started',
    });
    expect(validQuery.status).toEqual(['not_started']);
  });
});
