// @vitest-environment jsdom
import type { PerformanceReviewPartDto, PerformanceTemplateSpec } from '@bos/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

const actions = vi.hoisted(() => ({ reviewPartAction: vi.fn() }));
vi.mock('@/app/(app)/performance/reviews/[id]/actions', () => actions);

const { ReviewPartForm } = await import('./review-part-form');

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
});

const REVIEW = '00000000-0000-4000-8000-0000000000d1';
const AUTHOR = {
  id: '00000000-0000-4000-8000-0000000000e1',
  employeeNo: 'E-001',
  displayName: 'Anita Break',
  userId: null,
};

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

const text = (el: Element | null | undefined) =>
  (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

it('G1 the form draws one field per question of its part', async () => {
  mounted = await mountForm(
    <ReviewPartForm reviewId={REVIEW} kind="self" spec={SPEC} part={null} editable />,
  );
  const container = mounted.container;
  const body = text(container);
  expect(body).toContain('Overall');
  expect(body).toContain('Overall rating');
  expect(body).toContain('Highlights of the period');
  expect(body).not.toContain('How was working together?');

  const hidden = container.querySelector('input[type="hidden"][name="q.overall_rating"]');
  const trigger = hidden?.parentElement?.querySelector('button');
  await click(trigger ?? null);
  const options = [...document.querySelectorAll('[role="option"]')].map((el) => text(el));
  expect(options).toEqual([
    'Not answered',
    '1 · Well below expectations',
    '2 · Below expectations',
    '3 · Meets expectations',
    '4 · Above expectations',
    '5 · Well above expectations',
  ]);
  expect(container.querySelector('textarea[name="q.highlights"]')).not.toBeNull();

  const buttons = [...container.querySelectorAll('button')].map((b) => text(b));
  expect(buttons).toContain('Save');
  expect(buttons).toContain('Submit');

  await mounted.unmount();
  mounted = await mountForm(
    <ReviewPartForm reviewId={REVIEW} kind="manager" spec={SPEC} part={null} editable />,
  );
  expect(text(mounted.container)).toContain('Manager rating');
  expect(mounted.container.querySelector('input[name="managerRating"]')).not.toBeNull();

  await mounted.unmount();
  const part: PerformanceReviewPartDto = {
    id: '00000000-0000-4000-8000-0000000000f1',
    partKind: 'self',
    author: AUTHOR,
    projectId: null,
    projectName: null,
    answers: {
      overall_rating: { rating: 4, text: null },
      highlights: { rating: null, text: 'Great work' },
    },
    status: 'submitted',
    submittedAt: '2026-12-07T06:00:00.000Z',
    version: 2,
  };
  mounted = await mountForm(
    <ReviewPartForm reviewId={REVIEW} kind="self" spec={SPEC} part={part} editable={false} />,
  );
  const readOnly = text(mounted.container);
  expect(readOnly).toContain('4 · Above expectations');
  expect(readOnly).toContain('Great work');
  const readButtons = [...mounted.container.querySelectorAll('button')].map((b) => text(b));
  expect(readButtons).not.toContain('Save');
  expect(readButtons).not.toContain('Submit');
});
