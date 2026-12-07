// @vitest-environment jsdom
import { DEFAULT_REMINDER_RULES } from '@bos/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { click, fill, mountForm } from '@/test/form-interactions';
import { ReminderRulesForm } from './reminder-rules-form';

vi.mock('../actions', () => ({ saveReminderRulesAction: vi.fn() }));
let mounted: Awaited<ReturnType<typeof mountForm>>;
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
});
it('adds, removes and checks steps', async () => {
  mounted = await mountForm(<ReminderRulesForm rules={DEFAULT_REMINDER_RULES} version={null} />);
  const rows = () => Array.from(mounted.container.querySelectorAll('input[type="number"]'));
  const buttons = (name: string) =>
    Array.from(mounted.container.querySelectorAll('button')).filter((b) => b.textContent === name);
  await click(buttons('Add step')[0]!);
  expect(rows()).toHaveLength(6);
  await fill(rows()[0]!, '-61');
  expect(mounted.container.textContent).toContain('Use a whole number from -60 to 365.');
  await fill(rows()[0]!, '7');
  expect(mounted.container.textContent).toContain('Each step needs its own day.');
  await click(buttons('Add step')[0]!);
  await click(buttons('Add step')[0]!);
  expect(rows()).toHaveLength(8);
  expect(buttons('Add step')[0]?.disabled).toBe(true);
  for (let i = 0; i < 7; i++) await click(buttons('Remove')[0]!);
  expect(rows()).toHaveLength(1);
  expect(buttons('Remove')[0]?.disabled).toBe(true);
});
