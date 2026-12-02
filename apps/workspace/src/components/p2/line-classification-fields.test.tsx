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
      act(() => {
        return Promise.resolve(
          unit.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })),
        );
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

it('fills HS when a mixed line becomes goods and preserves a typed unit on later picks', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  function Host() {
    const [line, setLine] = useState<LineClassification>({ description: '', uom: '' });
    return (
      <LineClassificationFields
        line={line}
        supplyType="mixed"
        error={() => undefined}
        change={(patch) => setLine((previous) => ({ ...previous, ...patch }))}
        options={{
          titles: ['Network switch'],
          units: ['pcs'],
          hsMode: 'optional',
          hsCodes: [{ code: '85176200', display: '8517.62.00', description: 'Switch' }],
          defaults: [{ title: 'Network switch', hsCode: '85176200', unit: 'pcs' }],
        }}
      />
    );
  }
  const mounted = await mountForm(<Host />);
  const field = (name: string) =>
    mounted.container.querySelector<HTMLInputElement>(`[aria-label="${name}"]`)!;
  const pick = async (name: string, text: string, choice: string) => {
    const input = field(name);
    await act(() => Promise.resolve(input.focus()));
    await click(input);
    if (input.tagName === 'TEXTAREA') {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        input,
        text,
      );
      await act(() => {
        return Promise.resolve(input.dispatchEvent(new Event('input', { bubbles: true })));
      });
    } else await fill(input, text);
    await click(
      [...document.querySelectorAll('[role="option"]')].find((o) =>
        o.textContent?.startsWith(choice),
      )!,
    );
    await act(() => Promise.resolve(input.blur()));
  };
  try {
    await pick('Title', 'Net', 'Network switch');
    await fill(mounted.container.querySelector('select'), 'goods');
    expect(field('HS code').value).toBe('85176200');
    await pick('Unit', 'box', 'Add');
    await pick('HS code', '8517', '8517.62.00');
    expect(field('Unit').value).toBe('box');
    expect(field('Title').value).toBe('Network switch');
  } finally {
    await mounted.unmount();
    vi.unstubAllGlobals();
  }
});

it('offers Add only when the typed title, HS code or unit matches no existing option', async () => {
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
    const [line, setLine] = useState<LineClassification>({ description: '', uom: '' });
    return (
      <LineClassificationFields
        line={line}
        supplyType="goods"
        error={() => undefined}
        change={(patch) => setLine((previous) => ({ ...previous, ...patch }))}
        options={{
          titles: ['Network switch'],
          units: ['pcs', 'box'],
          hsMode: 'optional',
          hsCodes: [{ code: '85176200', display: '8517.62.00', description: 'Switch' }],
          defaults: [],
        }}
      />
    );
  }
  const mounted = await mountForm(<Host />);
  const field = (name: string) =>
    mounted.container.querySelector<HTMLInputElement>(`[aria-label="${name}"]`)!;
  const offered = async (name: string, text: string) => {
    const input = field(name);
    await act(() => Promise.resolve(input.focus()));
    await click(input);
    if (input.tagName === 'TEXTAREA') {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        input,
        text,
      );
      await act(() => {
        return Promise.resolve(input.dispatchEvent(new Event('input', { bubbles: true })));
      });
    } else await fill(input, text);
    const rows = [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
    await act(() => Promise.resolve(input.blur()));
    return rows;
  };
  try {
    expect(await offered('Unit', 'box')).toEqual(['box']);
    expect(await offered('Unit', ' BOX ')).toEqual(['box']);
    expect(await offered('Unit', 'bo')).toEqual(['box', 'Add "bo"']);
    expect(await offered('Title', 'network SWITCH ')).not.toContain('Add "network SWITCH"');
    expect(await offered('Title', 'Network')).toContain('Add "Network"');
    expect((await offered('HS code', '8517.62.00')).some((r) => r?.startsWith('Add'))).toBe(false);
    expect((await offered('HS code', '85176200')).some((r) => r?.startsWith('Add'))).toBe(false);
    expect(await offered('HS code', '8517')).toContain('Add "8517"');
  } finally {
    await mounted.unmount();
    vi.unstubAllGlobals();
  }
});

it('finds an HS code typed in any spacing, and stores a new one as the digits the API keeps', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const seen: LineClassification[] = [];
  function Host() {
    const [line, setLine] = useState<LineClassification>({ description: '', uom: 'pcs' });
    seen.push(line);
    return (
      <LineClassificationFields
        line={line}
        supplyType="goods"
        error={() => undefined}
        change={(patch) => setLine((previous) => ({ ...previous, ...patch }))}
        options={{
          titles: [],
          units: ['pcs'],
          hsMode: 'optional',
          hsCodes: [{ code: '85176200', display: '8517.62.00', description: 'Switch' }],
          defaults: [],
        }}
      />
    );
  }
  const mounted = await mountForm(<Host />);
  const hs = () => mounted.container.querySelector<HTMLInputElement>('[aria-label="HS code"]')!;
  const rows = () => [...document.querySelectorAll('[role="option"]')].map((o) => o.textContent);
  const type = async (text: string) => {
    await act(() => Promise.resolve(hs().focus()));
    await click(hs());
    await fill(hs(), text);
  };
  try {
    for (const text of ['8517.6200', '8517 62 00']) {
      await type(text);
      expect(rows().some((r) => r?.startsWith('8517.62.00'))).toBe(true);
      expect(rows().some((r) => r?.startsWith('Add'))).toBe(false);
      await act(() => Promise.resolve(hs().blur()));
    }
    await type('8517.6201');
    expect(rows()).toEqual(['Add "8517.6201"']);
    await click(
      [...document.querySelectorAll('[role="option"]')].find((o) =>
        o.textContent?.startsWith('Add'),
      )!,
    );
    expect(seen.at(-1)?.hsCode).toBe('85176201');
  } finally {
    await mounted.unmount();
    vi.unstubAllGlobals();
  }
});
