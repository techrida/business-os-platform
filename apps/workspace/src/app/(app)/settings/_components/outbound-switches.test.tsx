// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/app/(app)/settings/_components/actions', () => ({
  saveSettingsPageAction: vi.fn(),
  saveCardAction: vi.fn(),
  resetSettingAction: vi.fn(),
}));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { CARD_KEYS, RESET_KEYS } from './card-keys';
import { SettingCard } from './setting-card';
import { SETTING_COPY, type FieldSpec } from './setting-fields';
import { isFieldAtDefault, parseSettingInput } from './setting-input';

const SWITCHES = [
  ['outbound.payment_reminders', 'Payment reminders to customers'],
  ['outbound.payment_notices', 'Payment notices and the rejection reason'],
  ['outbound.customer_statement', 'Statement in the customer portal'],
  ['outbound.contract_signing', 'Contract signing requests'],
  ['outbound.vendor_emails', 'Emails to vendors'],
  ['outbound.vendor_payment_status', 'Payment status in the vendor portal'],
] as const;

let mounted: Awaited<ReturnType<typeof mountForm>> | undefined;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('the outbound switches', () => {
  it.each(SWITCHES)('%s has its label and is a yes/no field', (key, label) => {
    expect(SETTING_COPY[key]).toMatchObject({ label, kind: 'boolean' });
    expect(SETTING_COPY[key]?.help).toEqual(expect.any(String));
    expect(SETTING_COPY[key]?.help?.length).toBeGreaterThan(0);
  });

  it('the outbound messages section may write exactly the six switches', () => {
    const keys = SWITCHES.map(([key]) => key);
    expect(CARD_KEYS['outbound-messages']).toEqual(keys);
    expect(RESET_KEYS['outbound-messages']).toEqual(keys);
  });

  it.each(SWITCHES)('%s parses on and off and refuses text', (key) => {
    expect(parseSettingInput(key, { kind: 'boolean', value: true })).toEqual({
      ok: true,
      value: true,
    });
    expect(parseSettingInput(key, { kind: 'boolean', value: false })).toEqual({
      ok: true,
      value: false,
    });
    expect(parseSettingInput(key, { kind: 'text', value: 'true' })).toMatchObject({
      ok: false,
      message: 'Choose on or off.',
    });
    expect(isFieldAtDefault(key, { kind: 'boolean', value: false })).toBe(true);
  });

  it('toggling a switch in its card offers Undo', async () => {
    const spec: FieldSpec = {
      key: 'outbound.vendor_emails',
      label: 'Emails to vendors',
      kind: 'boolean',
      current: { kind: 'boolean', value: false },
      defaultValue: { kind: 'boolean', value: false },
      version: null,
      defaultText: 'Off',
      isDefault: true,
    };
    mounted = await mountForm(
      <SettingCard section="outbound-messages" title="Messages to vendors" fields={[spec]} />,
    );
    const box = document.querySelector<HTMLButtonElement>('button[role="checkbox"]');
    expect(box?.getAttribute('aria-checked')).toBe('false');
    await click(box);
    expect(box?.getAttribute('aria-checked')).toBe('true');
    expect(
      document.querySelector('button[aria-label="Undo change to Emails to vendors"]'),
    ).not.toBeNull();
  });
});
