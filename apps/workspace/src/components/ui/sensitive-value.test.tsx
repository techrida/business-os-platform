// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm, settle } from '@/test/form-interactions';

import { SensitiveValue, type SensitiveValueProps } from './sensitive-value';

vi.mock('next/navigation', () => ({ usePathname: () => '/me/profile' }));

let view: Awaited<ReturnType<typeof mountForm>> | null = null;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(async () => {
  await view?.unmount();
  view = null;
});

async function mount(reveal: SensitiveValueProps['reveal']) {
  view = await mountForm(<SensitiveValue label="PAN" masked="•••• 1234" reveal={reveal} />);
  return view.container;
}

const button = (container: HTMLElement, name: string) =>
  container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
const value = (container: HTMLElement) =>
  container.querySelector('span[aria-label="PAN"]')?.textContent;

describe('SensitiveValue', () => {
  it('shows the masked value, then the full value after Show, and hides it again', async () => {
    const reveal = vi.fn(() => Promise.resolve({ value: 'ABCD1234' }));
    const container = await mount(reveal);
    expect(value(container)).toBe('•••• 1234');
    expect(container.textContent).not.toContain('ABCD1234');

    await click(button(container, 'Show PAN'));
    await settle();
    expect(reveal).toHaveBeenCalledTimes(1);
    expect(value(container)).toBe('ABCD1234');
    expect(button(container, 'Hide PAN')?.textContent).toBe('Hide');
    expect(button(container, 'Show PAN')).toBeNull();

    await click(button(container, 'Hide PAN'));
    expect(value(container)).toBe('•••• 1234');
    expect(container.textContent).not.toContain('ABCD1234');
    expect(button(container, 'Show PAN')?.textContent).toBe('Show');
  });

  it('asks for a fresh sign-in when the server wants one', async () => {
    const container = await mount(() => Promise.resolve({ stepUp: true as const }));
    await click(button(container, 'Show PAN'));
    await settle();
    const link = [...container.querySelectorAll('a')].find(
      (a) => a.textContent === 'Sign in again to see this.',
    );
    expect(link).toBeDefined();
    expect(link?.getAttribute('href')?.startsWith('/auth/login?prompt=login&max_age=0')).toBe(true);
    expect(link?.getAttribute('href')).toContain(encodeURIComponent('/me/profile'));
    expect(value(container)).toBe('•••• 1234');
  });

  it('says it could not show the value when the call fails', async () => {
    const container = await mount(() => Promise.reject(new Error('down')));
    await click(button(container, 'Show PAN'));
    await settle();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      'Could not show this. Try again.',
    );
    expect(value(container)).toBe('•••• 1234');
    expect(button(container, 'Show PAN')?.disabled).toBe(false);
  });
});
