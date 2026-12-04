// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

vi.mock('@/app/(app)/settings/_components/actions', () => ({
  saveSettingsPageAction: vi.fn(),
  saveCardAction: vi.fn(),
  resetSettingAction: vi.fn(),
}));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { CARD_KEYS } from './card-keys';
import { SettingCard } from './setting-card';
import { SETTING_COPY, sameFieldValue, toFieldValue, type FieldSpec } from './setting-fields';
import { isFieldAtDefault, parseSettingInput } from './setting-input';

const KEY = 'users.self_profile_edit';

function spec(on: boolean): FieldSpec {
  return {
    key: KEY,
    label: 'Allow people to change their picture and name',
    kind: 'boolean',
    current: { kind: 'boolean', value: on },
    defaultValue: { kind: 'boolean', value: true },
    version: on ? null : 3,
    defaultText: 'On',
    isDefault: on,
  };
}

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

describe('a yes/no setting', () => {
  it('has its copy and belongs to the Users card', () => {
    expect(SETTING_COPY[KEY]).toMatchObject({
      label: 'Allow people to change their picture and name',
      kind: 'boolean',
    });
    expect(CARD_KEYS.users).toContain(KEY);
  });

  it('reads a stored value, comparing yes with yes', () => {
    expect(toFieldValue('boolean', false)).toEqual({ kind: 'boolean', value: false });
    expect(toFieldValue('boolean', true)).toEqual({ kind: 'boolean', value: true });
    expect(
      sameFieldValue({ kind: 'boolean', value: false }, { kind: 'boolean', value: false }),
    ).toBe(true);
    expect(
      sameFieldValue({ kind: 'boolean', value: false }, { kind: 'boolean', value: true }),
    ).toBe(false);
  });

  it('saves off as false, and knows on is the default', () => {
    expect(parseSettingInput(KEY, { kind: 'boolean', value: false })).toEqual({
      ok: true,
      value: false,
    });
    expect(parseSettingInput(KEY, { kind: 'text', value: 'false' }).ok).toBe(false);
    expect(isFieldAtDefault(KEY, { kind: 'boolean', value: true })).toBe(true);
    expect(isFieldAtDefault(KEY, { kind: 'boolean', value: false })).toBe(false);
  });

  it('shows a design-system checkbox with the label, and toggling it offers Undo', async () => {
    mounted = await mountForm(
      <SettingCard section="users" title="Profiles" fields={[spec(true)]} />,
    );
    const box = document.querySelector<HTMLButtonElement>('button[role="checkbox"]');
    expect(box?.getAttribute('aria-checked')).toBe('true');
    const label = document.querySelector(`label[for="${box?.id}"]`);
    expect(label?.textContent).toContain('Allow people to change their picture and name');
    expect(document.querySelector('input[type="checkbox"]:not([aria-hidden="true"])')).toBeNull();

    await click(box);
    expect(box?.getAttribute('aria-checked')).toBe('false');
    expect(
      document.querySelector(
        'button[aria-label="Undo change to Allow people to change their picture and name"]',
      ),
    ).not.toBeNull();
  });
});
