// @vitest-environment jsdom
import { act, useState } from 'react';
import { expect, it, vi } from 'vitest';
import { click, fill, mountForm } from '@/test/form-interactions';
import { LineClassificationFields, type LineClassification } from './line-classification-fields';

it('opens all units, filters, navigates to Add, and restores on Escape', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  function Host() {
    const [line, setLine] = useState<LineClassification>({ description: '', uom: 'pcs' });
    return (
      <LineClassificationFields
        line={line}
        change={(patch) => setLine({ ...line, ...patch })}
        error={() => undefined}
        supplyType="goods"
        options={{
          titles: [],
          defaults: [],
          hsCodes: [],
          hsMode: 'optional',
          units: ['pcs', 'pack', 'box'],
        }}
      />
    );
  }
  const mounted = await mountForm(<Host />);
  try {
    const unit = mounted.container.querySelector<HTMLInputElement>('input[aria-label="Unit"]')!;
    const key = (key: string) =>
      act(async () => {
        unit.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      });
    const options = () =>
      [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
    await click(unit);
    expect(options()).toContain('box');
    await fill(unit, 'pa');
    expect(options()).toEqual(['pack', 'Add "pa"']);
    await key('ArrowDown');
    await key('ArrowUp');
    await key('ArrowDown');
    expect(document.getElementById(unit.getAttribute('aria-activedescendant')!)?.textContent).toBe(
      'Add "pa"',
    );
    await key('Enter');
    expect(unit.value).toBe('pa');
    await fill(unit, 'other');
    await key('Escape');
    expect(unit.value).toBe('pa');
  } finally {
    await mounted.unmount();
    vi.unstubAllGlobals();
  }
});
