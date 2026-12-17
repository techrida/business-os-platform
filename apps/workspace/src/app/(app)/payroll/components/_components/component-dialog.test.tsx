// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, fill, mountForm } from '@/test/form-interactions';

const actions = vi.hoisted(() => ({ createComponentAction: vi.fn() }));
const router = vi.hoisted(() => ({ refresh: vi.fn() }));

vi.mock('../actions', () => actions);
vi.mock('next/navigation', () => ({ useRouter: () => router }));

import { ComponentDialog } from './component-dialog';

describe('ComponentDialog', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    actions.createComponentAction.mockReset();
    router.refresh.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('resets form state and idempotency key after closing a completed submission', async () => {
    actions.createComponentAction
      .mockResolvedValueOnce({ status: 'done', message: 'BASIC_A added.' })
      .mockResolvedValueOnce({ status: 'done', message: 'HRA_A added.' });

    const mounted = await mountForm(<ComponentDialog />);
    try {
      const trigger = () =>
        [...mounted.container.querySelectorAll('button')].find(
          (button) => button.textContent?.trim() === 'New component',
        ) ?? null;

      await click(trigger());
      const firstCode = document.querySelector<HTMLInputElement>(
        '[role="dialog"] input[name="code"]',
      );
      const firstKey = document.querySelector<HTMLInputElement>(
        '[role="dialog"] input[name="idempotencyKey"]',
      )?.value;
      expect(firstCode).toBeInstanceOf(HTMLInputElement);
      await fill(firstCode, 'BASIC_A');
      await click(
        document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]'),
      );

      expect(document.querySelector('[role="dialog"] [role="status"]')?.textContent).toBe(
        'BASIC_A added.',
      );

      const doneButton = [...document.querySelectorAll('[role="dialog"] button')].find(
        (button) => button.textContent?.trim() === 'Done',
      );
      await click(doneButton ?? null);
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(router.refresh).toHaveBeenCalledTimes(1);

      await click(trigger());
      const secondCode = document.querySelector<HTMLInputElement>(
        '[role="dialog"] input[name="code"]',
      );
      const secondKey = document.querySelector<HTMLInputElement>(
        '[role="dialog"] input[name="idempotencyKey"]',
      )?.value;
      expect(secondCode).toBeInstanceOf(HTMLInputElement);
      expect(secondCode?.value).toBe('');
      expect(secondKey).toBeTruthy();
      expect(secondKey).not.toBe(firstKey);
    } finally {
      await mounted.unmount();
    }
  });
});
