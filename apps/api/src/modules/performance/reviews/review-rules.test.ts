import type { PerformanceTemplateSpec } from '@bos/contracts';
import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import {
  canInvite,
  canSavePart,
  canSubmitPart,
  checkAnswers,
  checkScore,
  goalsEditable,
  managerSubmitTooEarly,
  missingRequired,
  type PartGate,
} from './review-rules';

const SPEC: PerformanceTemplateSpec = {
  ratingScale: {
    min: 1,
    max: 5,
    labels: [
      { value: 1, label: 'Well below expectations' },
      { value: 2, label: 'Below expectations' },
      { value: 3, label: 'Meets expectations' },
      { value: 4, label: 'Above expectations' },
      { value: 5, label: 'Well above expectations' },
    ],
  },
  sections: [
    {
      id: 'overall',
      title: 'Overall',
      answeredBy: ['self', 'manager'],
      questions: [
        {
          id: 'overall_rating',
          label: 'Overall rating',
          kind: 'rating',
          required: true,
          weight: null,
        },
        {
          id: 'highlights',
          label: 'Highlights of the period',
          kind: 'text',
          required: true,
          weight: null,
        },
      ],
    },
    {
      id: 'project_work',
      title: 'Project work',
      answeredBy: ['pm_feedback'],
      questions: [
        {
          id: 'collaboration',
          label: 'How was working together?',
          kind: 'text',
          required: true,
          weight: null,
        },
      ],
    },
  ],
  goalsEnabled: true,
};

describe('review-rules', () => {
  it.each<{
    name: string;
    gate: PartGate;
    save: boolean;
    submit: boolean;
    tooEarly?: boolean;
  }>([
    {
      name: 'self in not_started / self_review (null) saves, cannot submit',
      gate: {
        kind: 'self',
        reviewStatus: 'not_started',
        cycleStatus: 'self_review',
        partStatus: null,
        today: '2026-12-07',
        selfDue: '2026-12-10',
      },
      save: true,
      submit: false,
    },
    {
      name: 'self in not_started / self_review (draft) saves and submits',
      gate: {
        kind: 'self',
        reviewStatus: 'not_started',
        cycleStatus: 'self_review',
        partStatus: 'draft',
        today: '2026-12-07',
        selfDue: '2026-12-10',
      },
      save: true,
      submit: true,
    },
    {
      name: 'self in self_submitted refused',
      gate: {
        kind: 'self',
        reviewStatus: 'self_submitted',
        cycleStatus: 'manager_review',
        partStatus: 'draft',
        today: '2026-12-07',
        selfDue: '2026-12-10',
      },
      save: false,
      submit: false,
    },
    {
      name: 'manager submit in not_started before self_due refused (tooEarly)',
      gate: {
        kind: 'manager',
        reviewStatus: 'not_started',
        cycleStatus: 'self_review',
        partStatus: 'draft',
        today: '2026-12-07',
        selfDue: '2026-12-10',
      },
      save: true,
      submit: false,
      tooEarly: true,
    },
    {
      name: 'manager submit in not_started on self_due refused (tooEarly)',
      gate: {
        kind: 'manager',
        reviewStatus: 'not_started',
        cycleStatus: 'self_review',
        partStatus: 'draft',
        today: '2026-12-10',
        selfDue: '2026-12-10',
      },
      save: true,
      submit: false,
      tooEarly: true,
    },
    {
      name: 'manager submit in not_started after self_due allowed',
      gate: {
        kind: 'manager',
        reviewStatus: 'not_started',
        cycleStatus: 'self_review',
        partStatus: 'draft',
        today: '2026-12-11',
        selfDue: '2026-12-10',
      },
      save: true,
      submit: true,
      tooEarly: false,
    },
    {
      name: 'manager submit in self_submitted allowed',
      gate: {
        kind: 'manager',
        reviewStatus: 'self_submitted',
        cycleStatus: 'manager_review',
        partStatus: 'draft',
        today: '2026-12-07',
        selfDue: '2026-12-10',
      },
      save: true,
      submit: true,
      tooEarly: false,
    },
    {
      name: 'manager in manager_submitted refused',
      gate: {
        kind: 'manager',
        reviewStatus: 'manager_submitted',
        cycleStatus: 'manager_review',
        partStatus: 'draft',
        today: '2026-12-11',
        selfDue: '2026-12-10',
      },
      save: false,
      submit: false,
    },
    {
      name: 'pm_feedback in moderation allowed',
      gate: {
        kind: 'pm_feedback',
        reviewStatus: 'manager_submitted',
        cycleStatus: 'moderation',
        partStatus: 'draft',
        today: '2026-12-11',
        selfDue: '2026-12-10',
      },
      save: true,
      submit: true,
    },
    {
      name: 'pm_feedback without draft part refused',
      gate: {
        kind: 'pm_feedback',
        reviewStatus: 'self_submitted',
        cycleStatus: 'manager_review',
        partStatus: null,
        today: '2026-12-11',
        selfDue: '2026-12-10',
      },
      save: false,
      submit: false,
    },
    {
      name: 'addendum never writable here',
      gate: {
        kind: 'addendum',
        reviewStatus: 'released',
        cycleStatus: 'moderation',
        partStatus: null,
        today: '2026-12-11',
        selfDue: null,
      },
      save: false,
      submit: false,
    },
    {
      name: 'any part in draft cycle refused',
      gate: {
        kind: 'self',
        reviewStatus: 'not_started',
        cycleStatus: 'draft',
        partStatus: 'draft',
        today: '2026-12-07',
        selfDue: null,
      },
      save: false,
      submit: false,
    },
  ])('R1 part gates: $name', ({ gate, save, submit, tooEarly }) => {
    expect(canSavePart(gate)).toBe(save);
    expect(canSubmitPart(gate)).toBe(submit);
    if (tooEarly !== undefined) {
      expect(managerSubmitTooEarly(gate)).toBe(tooEarly);
    }
  });

  it('R1 part gates, answers and scores follow the template and the state tables', () => {
    expect(canInvite('not_started', 'self_review')).toBe(true);
    expect(canInvite('manager_submitted', 'moderation')).toBe(true);
    expect(canInvite('moderated', 'moderation')).toBe(false);
    expect(canInvite('self_submitted', 'released')).toBe(false);

    expect(goalsEditable('employee', 'not_started', 'self_review')).toBe(true);
    expect(goalsEditable('employee', 'self_submitted', 'manager_review')).toBe(false);
    expect(goalsEditable('manager', 'self_submitted', 'manager_review')).toBe(true);
    expect(goalsEditable('manager', 'manager_submitted', 'manager_review')).toBe(false);

    expect(() => checkAnswers(SPEC, 'self', { nope: { rating: null, text: 'x' } })).toThrowError(
      new BadRequestException({
        code: 'bad_request',
        message: 'Answer for an unknown question: nope',
      }),
    );

    expect(() =>
      checkAnswers(SPEC, 'self', { overall_rating: { rating: 6, text: null } }),
    ).toThrowError(
      new BadRequestException({
        code: 'bad_request',
        message: 'Overall rating: choose a rating from 1 to 5',
      }),
    );

    expect(() =>
      checkAnswers(SPEC, 'self', { overall_rating: { rating: null, text: 'oops' } }),
    ).toThrowError(
      new BadRequestException({
        code: 'bad_request',
        message: 'Overall rating: this question takes a rating, not text',
      }),
    );

    expect(() =>
      checkAnswers(SPEC, 'self', { highlights: { rating: 4, text: null } }),
    ).toThrowError(
      new BadRequestException({
        code: 'bad_request',
        message: 'Highlights of the period: this question takes text, not a rating',
      }),
    );

    expect(() =>
      checkAnswers(SPEC, 'self', { collaboration: { rating: null, text: 'good' } }),
    ).toThrowError(
      new BadRequestException({
        code: 'bad_request',
        message: 'Answer for an unknown question: collaboration',
      }),
    );

    expect(
      missingRequired(SPEC, 'self', {
        overall_rating: { rating: 4, text: null },
        highlights: { rating: null, text: '  ' },
      }),
    ).toEqual(['highlights']);

    expect(() => checkScore(SPEC, 3.456, 'Scores')).toThrowError(
      new BadRequestException({
        code: 'bad_request',
        message: 'Scores must be between 1 and 5 with at most 2 decimals.',
      }),
    );
    expect(checkScore(SPEC, 4.5, 'Scores')).toBe('4.50');
  });
});
