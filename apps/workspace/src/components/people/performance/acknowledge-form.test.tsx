// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { mountForm } from '@/test/form-interactions';

const actions = vi.hoisted(() => ({ acknowledgeAction: vi.fn() }));
vi.mock('@/app/(app)/performance/reviews/[id]/actions', () => actions);

const { AcknowledgeForm } = await import('./acknowledge-form');

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
});

it('G6 the acknowledge form has a comment, the disagree tick and the button', async () => {
  mounted = await mountForm(
    <AcknowledgeForm reviewId="00000000-0000-4000-8000-0000000000d1" reviewVersion={7} />,
  );
  expect(mounted.container.textContent).toContain('Comment');
  expect(mounted.container.textContent).toContain('I disagree with this review');
  expect(mounted.container.querySelector('button[type="submit"]')?.textContent).toContain(
    'Acknowledge',
  );
  expect(
    mounted.container.querySelector('input[name="expectedVersion"]')?.getAttribute('value'),
  ).toBe('7');
});
