// @vitest-environment jsdom
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';
import { Checklist, type ChecklistItem } from './checklist';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children?: React.ReactNode }) =>
    createElement('a', { href }, children),
}));

const items: ChecklistItem[] = [
  {
    key: 'k1',
    label: 'Bank accounts not reconciled',
    state: 'open',
    ok: false,
    blockers: 2,
    detail: '2 accounts',
    waivable: true,
  },
  {
    key: 'k2',
    label: 'Payroll run locked',
    state: 'done',
    ok: true,
    blockers: 0,
    detail: 'Locked',
    waivable: true,
    signedBy: 'Asha Rai',
    note: 'Checked with payroll',
  },
];

let mounted: Awaited<ReturnType<typeof mountForm>> | null = null;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  document.body.innerHTML = '';
});

describe('Checklist', () => {
  it('renders states, blockers and the actions', async () => {
    const onWaive = vi.fn();
    const onSign = vi.fn();
    mounted = await mountForm(
      createElement(Checklist, { items, readOnly: false, onWaive, onSign }),
    );
    const { container } = mounted;
    expect(container.textContent).toContain('2 blocker(s)');
    expect(container.textContent).toContain('2 accounts');
    expect(container.textContent).toContain('Done');
    expect(container.textContent).toContain('Asha Rai');
    expect(container.textContent).toContain('Checked with payroll');

    const buttons = [...container.querySelectorAll('button')];
    const signButtons = buttons.filter((b) => b.textContent === 'Sign');
    expect(signButtons).toHaveLength(2);
    expect(signButtons[0]!.disabled).toBe(true);
    expect(signButtons[1]!.disabled).toBe(false);
    const waive = buttons.find((b) => b.textContent === 'Waive')!;
    await click(waive);
    expect(onWaive).toHaveBeenCalledWith('k1');

    await mounted.unmount();
    mounted = await mountForm(createElement(Checklist, { items, readOnly: true }));
    expect([...mounted.container.querySelectorAll('button')]).toHaveLength(0);
  });
});
