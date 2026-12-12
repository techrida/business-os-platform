// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { mountForm } from '@/test/form-interactions';
import { PhoneTaskLayout } from './phone-task-layout';

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
});

describe('PhoneTaskLayout', () => {
  it('shows the title, the back link and the primary action', async () => {
    mounted = await mountForm(
      <PhoneTaskLayout
        title="New expense"
        backHref="/expenses"
        primaryAction={<button type="button">Submit claim</button>}
      >
        <p>Body</p>
      </PhoneTaskLayout>,
    );
    const { container } = mounted;
    expect(container.querySelector('h1')?.textContent).toBe('New expense');
    const back = container.querySelector('a[aria-label="Back"]');
    expect(back?.getAttribute('href')).toBe('/expenses');
    const action = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === 'Submit claim',
    );
    expect(action).toBeDefined();
    // The action sits in its own bar after the body, not inside it.
    const body = [...container.querySelectorAll('p')].find((p) => p.textContent === 'Body');
    expect(body?.parentElement?.contains(action ?? null)).toBe(false);
    expect(action?.parentElement?.parentElement).toBe(body?.parentElement?.parentElement);
    await mounted.unmount();

    mounted = await mountForm(
      <PhoneTaskLayout title="New expense" primaryAction={<button type="button">Go</button>}>
        <p>Body</p>
      </PhoneTaskLayout>,
    );
    expect(mounted.container.querySelector('a')).toBeNull();
  });
});
