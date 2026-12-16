// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { mountForm } from '@/test/form-interactions';

const actions = vi.hoisted(() => ({ moderateAction: vi.fn() }));
vi.mock('@/app/(app)/performance/reviews/[id]/actions', () => actions);

const { ModerationPanel } = await import('./moderation-panel');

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

it('G7 the moderation panel reads or edits', async () => {
  mounted = await mountForm(
    <ModerationPanel
      reviewId="00000000-0000-4000-8000-0000000000d1"
      reviewVersion={3}
      managerRating="4.00"
      finalRating="3.50"
      moderationNote="Calibrated"
      editable={false}
    />,
  );
  expect(mounted.container.textContent).toContain('Manager rating');
  expect(mounted.container.textContent).toContain('Final rating');
  expect(mounted.container.textContent).toContain('Moderation note');
  expect(mounted.container.querySelector('button[type="submit"]')).toBeNull();
  await mounted.unmount();
  mounted = await mountForm(
    <ModerationPanel
      reviewId="00000000-0000-4000-8000-0000000000d1"
      reviewVersion={3}
      managerRating="4.00"
      finalRating="3.50"
      moderationNote="Calibrated"
      editable
    />,
  );
  expect(mounted.container.querySelector('input[name="finalRating"]')).not.toBeNull();
  expect(mounted.container.querySelector('textarea[name="moderationNote"]')).not.toBeNull();
  expect(mounted.container.querySelector('button[type="submit"]')?.textContent).toContain(
    'Moderate',
  );
});
