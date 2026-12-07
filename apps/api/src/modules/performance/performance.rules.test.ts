// Pure rules of performance templates and cycles (P7 unit H24, section 8b).
// Run with: pnpm --filter @bos/api exec vitest run src/modules/performance/performance.rules.test.ts
import {
  PERFORMANCE_REVIEW_STATUSES,
  type PerformanceQuestion,
  type PerformanceTemplateSpec,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  CYCLE_NEXT_PHASE,
  checkCycleDates,
  reviewDueOn,
  validateTemplateSpec,
} from './performance.rules';

/** DEFAULT_TEMPLATE_SPEC of the workspace, written out (the workspace constant is not imported here). */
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

const copy = (): PerformanceTemplateSpec => structuredClone(SPEC);

const rating = (id: string, weight: number | null): PerformanceQuestion => ({
  id,
  label: `Question ${id}`,
  kind: 'rating',
  required: true,
  weight,
});

/** Two rating questions with the given weights in one section answered by self and manager. */
function weighted(a: number, b: number): PerformanceTemplateSpec {
  const s = copy();
  s.sections = [
    {
      id: 's1',
      title: 'Overall',
      answeredBy: ['self', 'manager'],
      questions: [rating('q1', a), rating('q2', b)],
    },
  ];
  return s;
}

describe('performance rules', () => {
  it('R1 validateTemplateSpec accepts a good spec and names each problem', () => {
    expect(validateTemplateSpec(SPEC)).toEqual([]);

    const flatScale = copy();
    flatScale.ratingScale = { min: 5, max: 5, labels: [] };
    expect(validateTemplateSpec(flatScale)).toEqual([
      'The rating scale must run upwards between 0 and 10.',
    ]);

    const offScale = copy();
    offScale.ratingScale.labels.push({ value: 9, label: 'Off the scale' });
    expect(validateTemplateSpec(offScale)).toEqual(['Rating labels must lie on the scale.']);

    const twoLabels = copy();
    twoLabels.ratingScale.labels.push({ value: 3, label: 'Also three' });
    expect(validateTemplateSpec(twoLabels)).toEqual(['Each rating value can have one label.']);

    const twoSections = copy();
    twoSections.sections.push({
      id: 's1',
      title: 'Again',
      answeredBy: ['manager'],
      questions: [rating('q9', null)],
    });
    expect(validateTemplateSpec(twoSections)).toEqual(['Section ids must be different.']);

    const twoQuestions = copy();
    twoQuestions.sections.push({
      id: 's2',
      title: 'More',
      answeredBy: ['manager'],
      questions: [rating('q1', null)],
    });
    expect(validateTemplateSpec(twoQuestions)).toEqual(['Question ids must be different.']);

    const twiceSelf = copy();
    const first = twiceSelf.sections[0];
    if (first === undefined) throw new Error('SPEC has a section');
    first.answeredBy = ['self', 'self'];
    expect(validateTemplateSpec(twiceSelf)).toEqual([
      'A section lists the same answering part twice.',
    ]);

    const weightedText = copy();
    const text = weightedText.sections[0]?.questions[1];
    if (text === undefined) throw new Error('SPEC has a text question');
    text.weight = 10;
    expect(validateTemplateSpec(weightedText)).toContain(
      'Only rating questions can have a weight.',
    );

    expect(validateTemplateSpec(weighted(60, 30))).toEqual(['Weights must add up to 100.']);

    const pmOnly = copy();
    const only = pmOnly.sections[0];
    if (only === undefined) throw new Error('SPEC has a section');
    only.answeredBy = ['pm_feedback'];
    expect(validateTemplateSpec(pmOnly)).toEqual([
      'At least one section must be answered by the employee or the manager.',
    ]);
    // An empty list is refused by the schema; the rule still names it.
    only.answeredBy = [];
    expect(validateTemplateSpec(pmOnly)).toEqual([
      'At least one section must be answered by the employee or the manager.',
    ]);

    expect(validateTemplateSpec(weighted(60, 40))).toEqual([]);
  });

  it('R2 cycle dates, due dates and the next phase', () => {
    const base = {
      periodStart: '2026-01-01',
      periodEnd: '2026-12-31',
      selfDue: null,
      managerDue: null,
      releaseOn: null,
    };
    expect(checkCycleDates({ ...base, periodEnd: '2025-12-31' })).toEqual([
      'The period must end on or after its start.',
    ]);
    expect(checkCycleDates({ ...base, selfDue: '2026-12-10', managerDue: '2026-12-05' })).toEqual([
      'Due dates must be in order: self-review, manager review, release.',
    ]);
    expect(
      checkCycleDates({
        ...base,
        periodEnd: '2026-01-01',
        selfDue: '2026-12-10',
        managerDue: '2026-12-10',
        releaseOn: '2026-12-10',
      }),
    ).toEqual([]);
    expect(checkCycleDates(base)).toEqual([]);

    const cycle = { selfDue: '2026-12-10', managerDue: '2026-12-20' };
    expect(PERFORMANCE_REVIEW_STATUSES.map((s) => reviewDueOn(s, cycle))).toEqual([
      '2026-12-10',
      '2026-12-20',
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(Object.keys(CYCLE_NEXT_PHASE)).toEqual(['self_review', 'manager_review', 'moderation']);
  });
});
