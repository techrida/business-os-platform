// @vitest-environment jsdom
import type { WithholdingCodeDto } from '@bos/contracts';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { click, fill, mountForm, typeKeys } from '@/test/form-interactions';

// F20: the withholding codes editor on Settings > Tax. A 0% placeholder shows the Example badge, a code already on
// documents keeps its rate, applies-to and start date, and only a running code can be retired.

const actions = vi.hoisted(() => ({
  addWithholdingCodeAction: vi.fn(),
  changeWithholdingCodeAction: vi.fn(),
  retireWithholdingCodeAction: vi.fn(),
}));
vi.mock('./withholding-actions', () => actions);
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', NoopResizeObserver);

const { WithholdingCodesManager } = await import('./withholding-codes-manager');

const TODAY = '2026-11-20';
let n = 0;
const row = (over: Partial<WithholdingCodeDto> = {}): WithholdingCodeDto => {
  n += 1;
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    code: 'TDS-RENT',
    name: 'TDS on rent',
    appliesTo: 'payable',
    rateBp: 1000,
    effectiveFrom: '2026-01-01',
    effectiveTo: null,
    version: 2,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    isExample: false,
    signoffId: null,
    inUse: false,
    ...over,
  };
};

const buttonByText = (text: string): HTMLButtonElement | null =>
  Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === text) ??
  null;
const rowOf = (container: HTMLElement, code: string): HTMLTableRowElement | undefined =>
  Array.from(container.querySelectorAll<HTMLTableRowElement>('tbody tr')).find((tr) =>
    Array.from(tr.cells).some((cell) => cell.textContent?.trim() === code),
  );
/** The control a dialog field's label points at. */
const control = (dialog: Element, text: string): HTMLElement | null => {
  const label = Array.from(dialog.querySelectorAll('label')).find(
    (l) => l.textContent?.trim() === text,
  );
  return label ? document.getElementById(label.htmlFor) : null;
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
  document.body.innerHTML = '';
});

describe('WithholdingCodesManager', () => {
  it('shows the Example badge on a placeholder code only', async () => {
    const codes = [
      row({ code: 'TDS-ZERO', rateBp: 0, isExample: true }),
      row({ code: 'TDS-RENT', rateBp: 150 }),
    ];
    const mounted = await mountForm(<WithholdingCodesManager codes={codes} today={TODAY} />);
    expect(mounted.container.querySelector('caption')?.textContent).toBe('Withholding codes');
    const badges = Array.from(mounted.container.querySelectorAll('tbody *')).filter(
      (el) => el.children.length === 0 && el.textContent === 'Example',
    );
    expect(badges).toHaveLength(1);
    expect(rowOf(mounted.container, 'TDS-ZERO')?.textContent).toContain('Example');
    expect(rowOf(mounted.container, 'TDS-ZERO')?.textContent).toContain('0%');
    expect(rowOf(mounted.container, 'TDS-RENT')?.textContent).not.toContain('Example');
    expect(rowOf(mounted.container, 'TDS-RENT')?.textContent).toContain('1.5%');
    await mounted.unmount();
  });

  it('locks rate, applies-to and start date of a code in use', async () => {
    const used = row({ code: 'TDS-SVC', inUse: true });
    const mounted = await mountForm(<WithholdingCodesManager codes={[used]} today={TODAY} />);
    await click(buttonByText('Change TDS-SVC'));
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain(
      'This code is on documents already. To change its rate, retire it and add a new period.',
    );
    expect((control(dialog, 'Name') as HTMLInputElement).disabled).toBe(false);
    expect((control(dialog, 'Applies to') as HTMLButtonElement).disabled).toBe(true);
    expect((control(dialog, 'Rate') as HTMLInputElement).disabled).toBe(true);
    const date = control(dialog, 'In use from');
    const segments = Array.from(
      (date?.closest('[role="group"]') ?? date)?.querySelectorAll('[role="spinbutton"]') ?? [],
    );
    expect(segments.length).toBeGreaterThan(0);
    for (const segment of segments) expect(segment.getAttribute('aria-disabled')).toBe('true');
    await mounted.unmount();
  });

  it('offers no Retire on a code that has not started, and no actions on an ended one', async () => {
    const codes = [
      row({ code: 'FUTURE', effectiveFrom: '2026-12-01' }),
      row({ code: 'ENDED', effectiveTo: TODAY }),
      row({ code: 'CURRENT' }),
    ];
    const mounted = await mountForm(<WithholdingCodesManager codes={codes} today={TODAY} />);
    expect(buttonByText('Change FUTURE')).not.toBeNull();
    expect(buttonByText('Retire FUTURE')).toBeNull();
    expect(rowOf(mounted.container, 'ENDED')?.querySelector('button')).toBeNull();
    expect(buttonByText('Change CURRENT')).not.toBeNull();
    expect(buttonByText('Retire CURRENT')).not.toBeNull();
    await mounted.unmount();
  });

  it('adds a code from the dialog', async () => {
    actions.addWithholdingCodeAction.mockResolvedValue({
      status: 'ok',
      message: 'Withholding code TDS-GOODS added.',
    });
    const mounted = await mountForm(<WithholdingCodesManager codes={[]} today={TODAY} />);
    expect(mounted.container.textContent).toContain('No withholding codes yet');
    await click(buttonByText('Add'));
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Add withholding code');
    await fill(control(dialog, 'Name'), 'TDS on goods');
    await fill(control(dialog, 'Code'), 'tds-goods');
    expect((control(dialog, 'Code') as HTMLInputElement).value).toBe('TDS-GOODS');
    await typeKeys(control(dialog, 'Rate'), '1.5');
    await act(() => {
      dialog.querySelector('form')?.requestSubmit();
      return Promise.resolve();
    });
    expect(actions.addWithholdingCodeAction).toHaveBeenCalledWith(
      {
        code: 'TDS-GOODS',
        name: 'TDS on goods',
        appliesTo: 'payable',
        rate: '1.5',
        effectiveFrom: TODAY,
      },
      expect.stringMatching(/^[0-9a-f-]{36}$/),
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await mounted.unmount();
  });
});
