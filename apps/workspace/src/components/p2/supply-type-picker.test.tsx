// @vitest-environment jsdom
import type { SupplyType } from '@bos/contracts';
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { click, mountForm as mountFormRaw } from '@/test/form-interactions';

import { SupplyTypePicker } from './supply-type-picker';

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

let views: { unmount(): Promise<void> }[] = [];
async function mountForm(node: React.ReactNode) {
  const view = await mountFormRaw(node);
  views.push(view);
  return view;
}
afterEach(async () => {
  for (const view of views) await view.unmount();
  views = [];
});

function Picker({ onChange }: { onChange?: (value: SupplyType) => void }) {
  const [value, setValue] = useState<SupplyType | ''>('');
  return (
    <form>
      <SupplyTypePicker
        value={value}
        onChange={(next) => {
          onChange?.(next);
          setValue(next);
        }}
      />
    </form>
  );
}

/** A keypress as sent by Playwright: keydown and keyup back to back, before any 0 ms timer runs. */
async function tapKey(element: Element, key: string) {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    document.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('SupplyTypePicker', () => {
  it('moves the checked radio and reports the change on ArrowRight and ArrowDown', async () => {
    const seen: string[] = [];
    const { container } = await mountForm(<Picker onChange={(v) => seen.push(v)} />);
    const radios = [...container.querySelectorAll<HTMLElement>('[role="radio"]')];
    const [goods, services, mixed] = radios;
    expect(radios.map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false']);

    await click(goods!);
    expect(goods!.getAttribute('aria-checked')).toBe('true');
    await act(() => Promise.resolve(goods!.focus()));

    await tapKey(goods!, 'ArrowRight');
    expect(services!.getAttribute('aria-checked')).toBe('true');
    expect(goods!.getAttribute('aria-checked')).toBe('false');

    await tapKey(document.activeElement!, 'ArrowDown');
    expect(mixed!.getAttribute('aria-checked')).toBe('true');
    expect(services!.getAttribute('aria-checked')).toBe('false');
    expect(seen).toEqual(['goods', 'service', 'mixed']);
  });
});
