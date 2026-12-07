// @vitest-environment jsdom
import { act, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { mountForm } from '@/test/form-interactions';

import { SerialEntry } from './serial-entry';

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

/** Holds the list the way a form does, and reports every change. */
function Harness({ onChange }: { onChange: (serialNos: string[]) => void }) {
  const [value, setValue] = useState<string[]>([]);
  return (
    <SerialEntry
      name="serials"
      count={3}
      value={value}
      onChange={(next) => {
        onChange(next);
        setValue(next);
      }}
    />
  );
}

async function type(container: HTMLElement, text: string) {
  const box = container.querySelector('textarea');
  if (!box) throw new Error('no text area');
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text);
  await act(() => {
    box.dispatchEvent(new Event('input', { bubbles: true }));
    return Promise.resolve();
  });
}

describe('takes one serial per line and counts them', () => {
  it('takes one serial per line and counts them', async () => {
    const onChange = vi.fn();
    const mounted = await mountForm(<Harness onChange={onChange} />);
    unmount = mounted.unmount;
    const { container } = mounted;
    expect(container.querySelector('label')?.textContent).toContain('Serial numbers');
    expect(container.textContent).toContain('One serial number per line.');

    await type(container, 'A1\n A2 \n\n');
    expect(onChange).toHaveBeenLastCalledWith(['A1', 'A2']);
    expect(container.querySelector('textarea')?.value).toBe('A1\n A2 \n\n');
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe('2 of 3');
    expect(container.querySelector('[role="alert"]')).toBeNull();

    await type(container, 'A1\na1');
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Serial a1 is entered twice.',
    );
  });
});
