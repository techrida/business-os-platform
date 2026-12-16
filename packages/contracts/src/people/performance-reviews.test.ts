import { describe, expect, it } from 'vitest';

import {
  AcknowledgeReviewBodySchema,
  ADDENDUM_NOTE_KEY,
  AddReviewAddendumBodySchema,
  FinaliseReviewBodySchema,
  ListPerformanceReviewsQuerySchema,
  ModerateReviewBodySchema,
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

    expect(ListPerformanceReviewsQuerySchema.safeParse({ view: 'everyone' }).success).toBe(false);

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

  it('C2 moderation bodies refuse extra keys and bad shapes', () => {
    expect(
      ModerateReviewBodySchema.safeParse({ expectedVersion: 1, status: 'moderated' }).success,
    ).toBe(false);
    expect(AcknowledgeReviewBodySchema.safeParse({ expectedVersion: 1 }).success).toBe(false);
    expect(FinaliseReviewBodySchema.safeParse({ expectedVersion: 1, reason: '' }).success).toBe(
      false,
    );
    expect(AddReviewAddendumBodySchema.safeParse({ answers: {} }).success).toBe(false);

    expect(
      AcknowledgeReviewBodySchema.safeParse({ expectedVersion: 2, disagrees: true }).success,
    ).toBe(true);
    expect(ModerateReviewBodySchema.safeParse({ expectedVersion: 1 }).success).toBe(true);
    expect(ADDENDUM_NOTE_KEY).toBe('_note');
  });
});
