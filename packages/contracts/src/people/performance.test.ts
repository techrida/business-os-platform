// Performance template and cycle contracts (P7 unit H24, section 7): the spec and cycle bodies refuse bad shapes.
// Run with: pnpm --filter @bos/contracts exec vitest run src/people/performance.test.ts
import { describe, expect, it } from 'vitest';

import * as performance from './performance.js';
import {
  CreatePerformanceCycleBodySchema,
  PerformanceTemplateSpecSchema,
  type PerformanceTemplateSpec,
} from './performance.js';

const SPEC: PerformanceTemplateSpec = {
  ratingScale: {
    min: 1,
    max: 5,
    labels: [
      { value: 1, label: 'Below expectations' },
      { value: 3, label: 'Meets expectations' },
      { value: 5, label: 'Exceeds expectations' },
    ],
  },
  sections: [
    {
      id: 's1',
      title: 'Overall',
      answeredBy: ['self', 'manager'],
      questions: [
        { id: 'q1', label: 'Overall rating', kind: 'rating', required: true, weight: null },
        { id: 'q2', label: 'Highlights of the period', kind: 'text', required: true, weight: null },
      ],
    },
  ],
  goalsEnabled: true,
};

describe('performance contracts', () => {
  it('C1 spec and cycle bodies refuse bad shapes', () => {
    expect(PerformanceTemplateSpecSchema.safeParse(SPEC).success).toBe(true);

    const upperId = structuredClone(SPEC);
    upperId.sections[0]!.questions[0]!.id = 'Q1';
    const noQuestion = structuredClone(SPEC);
    noQuestion.sections[0]!.questions = [];
    const noPart = structuredClone(SPEC);
    noPart.sections[0]!.answeredBy = [];
    for (const bad of [upperId, noQuestion, noPart, { ...SPEC, extra: true }]) {
      expect(PerformanceTemplateSpecSchema.safeParse(bad).success).toBe(false);
    }

    expect(
      CreatePerformanceCycleBodySchema.safeParse({
        name: '2026 annual',
        periodStart: '2026-13-01',
        periodEnd: '2026-12-31',
        templateVersionId: '6f1c2c1e-2b8a-4f43-9d55-1a2b3c4d5e6f',
      }).success,
    ).toBe(false);

    expect(performance.PerformanceReviewListItemDtoSchema).toBeDefined();
  });
});
