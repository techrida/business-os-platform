// @vitest-environment jsdom
import type { TermsDeviation } from '@bos/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

import { NonStandardTermsBox } from './non-standard-terms-box';

const BANNER =
  "These terms differ from the customer's agreed terms. This quotation will need Management approval.";
const deviation: TermsDeviation = {
  paymentTermDiffers: true,
  termsTextUnmatched: false,
  customerPaymentTermId: '00000000-0000-4000-8000-000000000001',
  detectedAt: '2026-12-01T00:00:00.000Z',
};

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

async function mount(props: Partial<Parameters<typeof NonStandardTermsBox>[0]> = {}) {
  const onCheckedChange = vi.fn();
  const mounted = await mountForm(
    <NonStandardTermsBox
      checked={false}
      note=""
      onCheckedChange={onCheckedChange}
      onNoteChange={vi.fn()}
      deviation={null}
      {...props}
    />,
  );
  unmount = mounted.unmount;
  return { container: mounted.container, onCheckedChange };
}

const noteBox = (container: HTMLElement) =>
  [...container.querySelectorAll('label')].find((l) => l.textContent === 'What is different');

describe('NonStandardTermsBox', () => {
  it('W1 tick shows the note field', async () => {
    const { container, onCheckedChange } = await mount();
    expect(noteBox(container)).toBeUndefined();
    await click(container.querySelector('[role="checkbox"]'));
    expect(onCheckedChange).toHaveBeenCalledWith(true);
    await unmount?.();

    const checked = await mount({ checked: true, note: 'Net 60' });
    const label = noteBox(checked.container);
    expect(label).toBeDefined();
    const textarea = checked.container.querySelector(`#${CSS.escape(label!.htmlFor)}`);
    expect(textarea?.tagName).toBe('TEXTAREA');
    expect((textarea as HTMLTextAreaElement).value).toBe('Net 60');
  });

  it('W2 shows the banner when the server detected a deviation', async () => {
    const { container } = await mount({ deviation });
    expect(container.textContent).toContain(BANNER);
    await unmount?.();
    const none = await mount();
    expect(none.container.textContent).not.toContain(BANNER);
    expect(none.container.textContent).not.toContain('Management approval');
  });
});
