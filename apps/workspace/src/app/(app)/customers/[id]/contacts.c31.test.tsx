// @vitest-environment jsdom
// C31: the remove dialog keeps the main contact, and the reminder opt-out asks for a reason only when ticked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

vi.mock('server-only', () => ({}));
vi.mock('@/components/p2/customers/actions', () => ({
  removeContactAction: vi.fn((prev: unknown) => Promise.resolve(prev)),
  setRemindersOptOutAction: vi.fn((prev: unknown) => Promise.resolve(prev)),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ toast }));

const { RemoveContactDialog } = await import('./remove-contact-dialog');
const { RemindersOptOutSwitch } = await import('./reminders-opt-out-switch');

const CUSTOMER = '11111111-1111-4111-8111-111111111111';
const CONTACT = '22222222-2222-4222-8222-222222222222';
let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const removeButton = () =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (b) => b.textContent?.includes('Remove contact') === true,
  );
const blocked = (b: HTMLButtonElement | undefined) =>
  b?.disabled === true || b?.getAttribute('aria-disabled') === 'true';

describe('RemoveContactDialog (C31)', () => {
  it('the remove dialog refuses the main contact', async () => {
    const dialog = (isPrimary: boolean) => (
      <RemoveContactDialog
        contact={{ id: CONTACT, fullName: 'Sita Rai', isPrimary, version: 1 }}
        customerId={CUSTOMER}
        open
        onOpenChange={() => {}}
      />
    );
    mounted = await mountForm(dialog(true));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      'Choose another primary contact first.',
    );
    expect(blocked(removeButton())).toBe(true);
    await mounted.unmount();

    mounted = await mountForm(dialog(false));
    expect(blocked(removeButton())).toBe(false);
  });
});

describe('RemindersOptOutSwitch (C31)', () => {
  it('the opt-out form asks for a reason only when ticked', async () => {
    mounted = await mountForm(
      <RemindersOptOutSwitch customerId={CUSTOMER} customerVersion={2} optOut={false} reason={null} />,
    );
    const root = mounted.container;
    expect(root.querySelector('[name="reason"]')).toBeNull();
    const box = [...root.querySelectorAll('label')]
      .find((l) => l.textContent?.includes('Do not send automatic reminders'))
      ?.querySelector('button[role="checkbox"]');
    await click(box ?? null);
    expect(root.querySelector('[name="reason"]')).not.toBeNull();
    expect(root.textContent).toContain('Reason');
  });
});
