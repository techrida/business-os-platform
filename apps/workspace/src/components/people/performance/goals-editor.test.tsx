// @vitest-environment jsdom
import type { PerformanceGoalDto } from '@bos/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

const actions = vi.hoisted(() => ({ saveGoalsAction: vi.fn() }));
vi.mock('@/app/(app)/performance/reviews/[id]/actions', () => actions);

const { GoalsEditor } = await import('./goals-editor');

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
const GOAL = '00000000-0000-4000-8000-0000000000a1';
const AT = '2026-12-07T06:00:00.000Z';

const goal: PerformanceGoalDto = {
  id: GOAL,
  reviewId: REVIEW,
  title: 'Ship intake form',
  measure: 'Days',
  target: 'Q1',
  weight: '60.00',
  status: 'proposed',
  selfScore: null,
  sortOrder: 0,
  version: 1,
  createdAt: AT,
  updatedAt: AT,
};

const labels = (container: HTMLElement) =>
  [...container.querySelectorAll('label')].map((label) =>
    (label.textContent ?? '').replace(/\s+/g, ' ').trim(),
  );

it('G2 the goals editor shows the fields of the role', async () => {
  mounted = await mountForm(
    <GoalsEditor
      reviewId={REVIEW}
      reviewVersion={1}
      goals={[goal]}
      role="employee"
      ratingScale={{ min: 1, max: 5 }}
    />,
  );
  let all = labels(mounted.container);
  expect(all).toContain('Goal');
  expect(all).toContain('Self score');
  expect(all).not.toContain('Manager score');
  expect(all).not.toContain('Status');
  expect(
    [...mounted.container.querySelectorAll('button')].some(
      (b) => b.textContent?.trim() === 'Add goal',
    ),
  ).toBe(true);

  const add = [...mounted.container.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === 'Add goal',
  );
  await click(add ?? null);
  all = labels(mounted.container);
  expect(all.filter((label) => label === 'Goal')).toHaveLength(2);

  await mounted.unmount();
  mounted = await mountForm(
    <GoalsEditor
      reviewId={REVIEW}
      reviewVersion={1}
      goals={[goal]}
      role="manager"
      ratingScale={{ min: 1, max: 5 }}
    />,
  );
  all = labels(mounted.container);
  expect(all).toContain('Status');
  expect(all).toContain('Manager score');
  expect(all).not.toContain('Self score');

  await mounted.unmount();
  mounted = await mountForm(
    <GoalsEditor
      reviewId={REVIEW}
      reviewVersion={1}
      goals={[goal]}
      role={null}
      ratingScale={{ min: 1, max: 5 }}
    />,
  );
  const table = mounted.container.querySelector('table');
  expect(table).not.toBeNull();
  expect(table?.querySelector('caption')?.textContent).toBe('Goals');
  expect(mounted.container.querySelectorAll('button')).toHaveLength(0);
});
