// @vitest-environment jsdom
import type { CloseChecklistDto } from '@bos/contracts';
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, fill, mountForm } from '@/test/form-interactions';

const actions = vi.hoisted(() => ({
  signCloseItemAction: vi.fn(),
  waiveCloseItemAction: vi.fn(),
}));
const router = vi.hoisted(() => ({ refresh: vi.fn() }));

vi.mock('../actions', () => actions);
vi.mock('next/navigation', () => ({ useRouter: () => router }));

import { CloseChecklist } from './close-checklist';

const PERIOD_ID = '11111111-1111-4111-8111-111111111111';
const YEAR_ID = '22222222-2222-4222-8222-222222222222';
const CHECKLIST_ID = '33333333-3333-4333-8333-333333333333';
const AT = '2026-12-01T00:00:00.000Z';

const CHECKLIST: CloseChecklistDto = {
  id: CHECKLIST_ID,
  fiscalPeriodId: PERIOD_ID,
  status: 'open',
  version: 1,
  createdAt: AT,
  updatedAt: AT,
  canHardClose: false,
  period: {
    id: PERIOD_ID,
    fiscalYearId: YEAR_ID,
    periodNo: 1,
    bsYear: 2082,
    bsMonth: 4,
    name: 'Shrawan 2082',
    startDate: '2025-07-17',
    endDate: '2025-08-16',
    status: 'soft_closed',
    softClosedAt: AT,
    softClosedBy: '44444444-4444-4444-8444-444444444444',
    hardClosedAt: null,
    hardClosedBy: null,
    reopenRequestId: null,
    lastReopenReason: null,
    version: 2,
    createdAt: AT,
    updatedAt: AT,
    notPosted: 0,
  },
  items: [
    {
      id: '55555555-5555-4555-8555-555555555555',
      checklistId: CHECKLIST_ID,
      key: 'inventory',
      checkResult: { ok: true, blockers: 0, detail: 'No open adjustments.' },
      blockerCount: 0,
      state: 'open',
      signedBy: null,
      signedAt: null,
      note: null,
      version: 1,
      createdAt: AT,
      updatedAt: AT,
      label: 'Inventory',
      waivable: true,
      checkInstalled: true,
      signedByName: null,
    },
    {
      id: '66666666-6666-4666-8666-666666666666',
      checklistId: CHECKLIST_ID,
      key: 'bank_reconciliations',
      checkResult: { ok: false, blockers: 1, detail: 'One statement pending.' },
      blockerCount: 1,
      state: 'open',
      signedBy: null,
      signedAt: null,
      note: null,
      version: 2,
      createdAt: AT,
      updatedAt: AT,
      label: 'Bank reconciliations',
      waivable: true,
      checkInstalled: true,
      signedByName: null,
    },
  ],
};

describe('CloseChecklist', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    actions.signCloseItemAction.mockReset();
    actions.waiveCloseItemAction.mockReset();
    router.refresh.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('wires the Sign footer button to the dialog form and submits it', async () => {
    actions.signCloseItemAction.mockResolvedValue({ key: 'next-key', done: true });
    const mounted = await mountForm(<CloseChecklist checklist={CHECKLIST} canSign />);
    try {
      const signTrigger = [...mounted.container.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === 'Sign' && !button.disabled,
      );
      await click(signTrigger ?? null);

      const form = document.querySelector<HTMLFormElement>('[role="dialog"] form');
      const submitButton = document.querySelector<HTMLButtonElement>(
        '[role="dialog"] button[type="submit"]',
      );
      expect(form).toBeInstanceOf(HTMLFormElement);
      expect(submitButton?.form).toBe(form);

      await click(submitButton);

      expect(actions.signCloseItemAction).toHaveBeenCalledTimes(1);
      const submitted = actions.signCloseItemAction.mock.calls[0]?.[1] as FormData;
      expect(submitted.get('periodId')).toBe(PERIOD_ID);
      expect(submitted.get('key')).toBe('inventory');
      expect(submitted.get('expectedVersion')).toBe('1');
      expect(router.refresh).toHaveBeenCalledTimes(1);
    } finally {
      await mounted.unmount();
    }
  });

  it('wires the Waive footer button to the dialog form and sends the reason', async () => {
    actions.waiveCloseItemAction.mockResolvedValue({ key: 'next-key', done: true });
    const mounted = await mountForm(<CloseChecklist checklist={CHECKLIST} canSign />);
    try {
      const waiveButtons = [...mounted.container.querySelectorAll('button')].filter(
        (button) => button.textContent?.trim() === 'Waive',
      );
      await click(waiveButtons[1] ?? null);

      const note = document.querySelector<HTMLTextAreaElement>(
        '[role="dialog"] textarea[name="note"]',
      );
      const submitButton = document.querySelector<HTMLButtonElement>(
        '[role="dialog"] button[type="submit"]',
      );
      expect(note?.form).toBeInstanceOf(HTMLFormElement);
      expect(submitButton?.form).toBe(note?.form);

      await fill(note, 'Checked and accepted for this month');
      await click(submitButton);

      expect(actions.waiveCloseItemAction).toHaveBeenCalledTimes(1);
      const submitted = actions.waiveCloseItemAction.mock.calls[0]?.[1] as FormData;
      expect(submitted.get('key')).toBe('bank_reconciliations');
      expect(submitted.get('note')).toBe('Checked and accepted for this month');
    } finally {
      await mounted.unmount();
    }
  });

  it('closes the dialog when revalidation bumps the signed item version in the same transition', async () => {
    let bumpVersion: (() => void) | undefined;
    actions.signCloseItemAction.mockImplementation(async () => {
      await act(() => {
        bumpVersion?.();
        return Promise.resolve();
      });
      return { key: 'next-key', done: true };
    });

    function RevalidatingHarness() {
      const [checklist, setChecklist] = useState(CHECKLIST);
      bumpVersion = () =>
        setChecklist((prev) => ({
          ...prev,
          items: prev.items.map((item) =>
            item.key === 'inventory'
              ? { ...item, state: 'done' as const, version: item.version + 1 }
              : item,
          ),
        }));
      return <CloseChecklist checklist={checklist} canSign />;
    }

    const mounted = await mountForm(<RevalidatingHarness />);
    try {
      const signTrigger = [...mounted.container.querySelectorAll('button')].find(
        (button) => button.textContent?.trim() === 'Sign' && !button.disabled,
      );
      await click(signTrigger ?? null);
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();

      const submitButton = document.querySelector<HTMLButtonElement>(
        '[role="dialog"] button[type="submit"]',
      );
      await click(submitButton);

      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(router.refresh).toHaveBeenCalledTimes(1);
    } finally {
      await mounted.unmount();
    }
  });
});
