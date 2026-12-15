// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

import { CorrectRateDialog } from './correct-rate-dialog';

vi.mock('server-only', () => ({}));

let mounted: Awaited<ReturnType<typeof mountForm>>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(async () => {
  await mounted?.unmount();
  document.body.innerHTML = '';
});

it('W2 opens a correction form with a fixed rate context and no native validation', async () => {
  mounted = await mountForm(
    <CorrectRateDialog
      rate={{ id: 'rate-1', currency: 'USD', rateDate: '2026-12-09', rateNpr: '133' }}
      idempotencyKey="correction-key"
    />,
  );
  const trigger = Array.from(document.querySelectorAll('button')).find(
    (button) => button.textContent === 'Correct this rate',
  );
  await click(trigger ?? null);

  const dialog = document.querySelector('[role="dialog"]');
  const form = dialog?.querySelector('form');
  expect(dialog?.textContent).toContain('Correct the USD rate of 2026-12-09');
  expect(dialog?.textContent).toContain('Another Finance person approves the correction');
  expect(form?.noValidate).toBe(true);
  expect(form?.querySelector('[name="fxRateId"]')?.getAttribute('value')).toBe('rate-1');
  expect(form?.querySelector('[name="idempotencyKey"]')?.getAttribute('value')).toBe(
    'correction-key',
  );
  expect(form?.querySelector('[name="newRateNpr"]')).not.toBeNull();
  expect(form?.querySelector('[name="reason"]')).not.toBeNull();
  expect(dialog?.textContent).toContain('Send for approval');
});
