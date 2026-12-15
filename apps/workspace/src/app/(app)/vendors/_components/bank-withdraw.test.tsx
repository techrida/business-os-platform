// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, fill, mountForm, submit } from '@/test/form-interactions';

import type { PanelState } from '../_lib/state';

const actions = vi.hoisted(() => ({
  addContactAction: vi.fn(),
  decideBankAction: vi.fn(),
  grantPortalAction: vi.fn(),
  lifecycleAction: vi.fn(),
  proposeBankAction: vi.fn(),
  withdrawBankAction: vi.fn(),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../actions', () => actions);
vi.mock('@/components/ui/toast', () => ({ toast }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const { BankWithdraw } = await import('./panel-forms');
const { BlockedVendorBanner, BLOCKED_VENDOR_TEXT } =
  await import('../../procurement/blocked-vendor-banner');

const VENDOR = '11111111-1111-4111-8111-111111111111';
const ACCOUNT = '22222222-2222-4222-8222-222222222222';
let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  actions.withdrawBankAction.mockImplementation((prev: PanelState, form: FormData) =>
    Promise.resolve(
      form.get('reason') === ''
        ? { ...prev, errors: { reason: 'Say why you are withdrawing this bank change.' } }
        : { ...prev, errors: {}, saved: 'The bank change was withdrawn.', savedCount: 1 },
    ),
  );
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('BankWithdraw', () => {
  it('opens a reason form, validates an empty reason, then submits the account and reason', async () => {
    mounted = await mountForm(
      <BankWithdraw vendorId={VENDOR} accountId={ACCOUNT} idempotencyKey="key-1" />,
    );
    await click(mounted.container.querySelector('button'));
    const form = mounted.container.querySelector('form')!;
    await submit(mounted.container);
    expect(mounted.container.textContent).toContain(
      'Say why you are withdrawing this bank change.',
    );

    await fill(form.querySelector('textarea[name="reason"]'), 'The account details changed.');
    await submit(mounted.container);
    expect(actions.withdrawBankAction).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.any(FormData),
    );
    const posted = actions.withdrawBankAction.mock.calls.at(-1)?.[1] as FormData;
    expect(posted.get('accountId')).toBe(ACCOUNT);
    expect(posted.get('reason')).toBe('The account details changed.');
    expect(mounted.container.textContent).toContain('Withdraw bank change');
  });

  it('shows the blocked vendor notice', () => {
    const out = renderToStaticMarkup(<BlockedVendorBanner />);
    expect(BLOCKED_VENDOR_TEXT).toBe(
      'This vendor is blocked. New requests and orders cannot use it.',
    );
    expect(out).toContain(BLOCKED_VENDOR_TEXT);
  });
});
