// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { choose, mountForm } from '@/test/form-interactions';

import { ExpenseDesk } from './expense-desk';

let mounted: Awaited<ReturnType<typeof mountForm>>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(async () => {
  await mounted?.unmount();
  document.body.innerHTML = '';
});

describe('ExpenseDesk', () => {
  it('applies the status filter through the GET form when it changes', async () => {
    mounted = await mountForm(
      <ExpenseDesk view="claims" status={null} claims={[]} handoffs={null} />,
    );
    const form = mounted.container.querySelector('form');
    if (!form) throw new Error('Expected the expense filter form.');
    const requestSubmit = vi.fn();
    Object.defineProperty(form, 'requestSubmit', { configurable: true, value: requestSubmit });

    expect(form.method).toBe('get');
    expect(form.action).toContain('/expenses/all');
    expect(form.noValidate).toBe(true);
    expect(mounted.container.querySelector('button[type="submit"]')).toBeNull();

    await choose(mounted.container, 'status', 'Submitted');

    expect(requestSubmit).toHaveBeenCalledOnce();
    expect(Object.fromEntries(new FormData(form).entries())).toEqual({
      view: 'claims',
      status: 'submitted',
    });
  });
});
