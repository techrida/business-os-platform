// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm, submit } from '@/test/form-interactions';

const saveSettingsPageAction = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/app/(app)/settings/_components/actions', () => ({
  saveSettingsPageAction,
  saveCardAction: vi.fn(),
  resetSettingAction: vi.fn(),
}));
vi.mock('@/components/ui/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { CARD_KEYS } from './card-keys';
import { SettingCard } from './setting-card';
import { SettingsForm } from './settings-form';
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

  it('keeps an empty message line with no alert role, and makes it an alert only while it holds an error', async () => {
    mounted = await mountForm(
      <SettingsForm section="users" fields={[spec(true)]}>
        <SettingCard section="users" title="Profiles" fields={[spec(true)]} />
      </SettingsForm>,
    );
    const box = document.querySelector<HTMLButtonElement>('button[role="checkbox"]');
    const line = document.getElementById(`${box?.id}-error`);
    // UIP-FORM-010: the message line is reserved before any error. With no role it is not a page error either.
    expect(line).not.toBeNull();
    expect(line?.textContent).toBe('');
    expect(line?.hasAttribute('role')).toBe(false);
    expect(document.querySelector('[role="alert"]')).toBeNull();

    saveSettingsPageAction.mockResolvedValueOnce({
      status: 'error',
      message: 'Could not save.',
      saved: [],
      fieldErrors: { [KEY]: 'Change this setting while working in the main company.' },
      staleKeys: [],
    });
    await click(box);
    await submit(mounted.container);

    expect(line?.isConnected).toBe(true);
    expect(line?.getAttribute('role')).toBe('alert');
    expect(line?.textContent).toBe('Change this setting while working in the main company.');
    expect(box?.getAttribute('aria-describedby')?.split(' ')).toContain(line?.id);
  });

  it('reserves the height of the message line, so an error never moves the Save button (UIP-FORM-010)', async () => {
    mounted = await mountForm(
      <SettingsForm section="users" fields={[spec(true)]}>
        <SettingCard section="users" title="Profiles" fields={[spec(true)]} />
      </SettingsForm>,
    );
    const box = document.querySelector<HTMLButtonElement>('button[role="checkbox"]');
    const line = document.getElementById(`${box?.id}-error`);
    expect(line?.className).toMatch(/messageLine/);
    const css = readFileSync(
      resolve(process.cwd(), 'src/app/(app)/settings/_components/settings.module.css'),
      'utf8',
    );
    const rule = css.match(/(?:^|\n)\.messageLine(?:,[^{]*)?\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toMatch(/min-height: var\(--line-height-caption\)/);
  });
});

describe('a yes/no setting this entity may not change (a tenant-wide key outside the main company)', () => {
  const reason = 'Change this setting while working in the main company';
  const locked = (): FieldSpec => ({
    ...spec(false),
    help: 'People change their own picture and name.',
    writable: false,
  });

  it('shows its value, stays focusable, and gives the reason only in the tooltip', async () => {
    mounted = await mountForm(
      <SettingsForm section="users" fields={[locked()]}>
        <SettingCard section="users" title="Profiles" fields={[locked()]} />
      </SettingsForm>,
    );
    const box = document.querySelector<HTMLButtonElement>('button[role="checkbox"]')!;
    expect(box.getAttribute('aria-checked')).toBe('false');
    expect(box.getAttribute('aria-disabled')).toBe('true');
    expect(box.disabled).toBe(false);
    expect(box.hasAttribute('title')).toBe(false);
    expect(document.body.textContent).not.toContain(reason);
    expect(document.querySelector('[role="alert"]')).toBeNull();

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      box.focus();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.activeElement).toBe(box);
    const tip = document.querySelector('[role="tooltip"]');
    expect(tip?.textContent).toContain(reason);
    // A screen reader hears the reason on focus, alongside the help.
    expect(box.getAttribute('aria-describedby')?.split(' ')).toContain(tip?.id);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it('cannot be changed or reset, so Save never sends it', async () => {
    mounted = await mountForm(
      <SettingsForm section="users" fields={[locked()]}>
        <SettingCard section="users" title="Profiles" fields={[locked()]} />
      </SettingsForm>,
    );
    const box = document.querySelector<HTMLButtonElement>('button[role="checkbox"]')!;
    // Off is not the default, so a writable field would offer Reset to default here.
    expect(document.querySelector('[data-field-actions]')).toBeNull();
    await click(box);
    expect(box.getAttribute('aria-checked')).toBe('false');
    expect(document.querySelector('[data-field-actions]')).toBeNull();
    const save = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent === 'Save',
    );
    expect(save?.disabled).toBe(true);
    await submit(mounted.container);
    expect(saveSettingsPageAction).not.toHaveBeenCalled();
  });

  it('drops an unsaved edit when the field becomes locked while the form is open', async () => {
    let setLock: (writable: boolean) => void = () => undefined;
    function Example() {
      const [writable, setWritable] = useState(true);
      setLock = setWritable;
      const fields = [{ ...locked(), writable }];
      return (
        <SettingsForm section="users" fields={fields}>
          <SettingCard section="users" title="Profiles" fields={fields} />
        </SettingsForm>
      );
    }
    mounted = await mountForm(<Example />);
    const box = () => document.querySelector<HTMLButtonElement>('button[role="checkbox"]')!;
    await click(box());
    expect(box().getAttribute('aria-checked')).toBe('true');
    await act(() => Promise.resolve(setLock(false)));
    // The saved value shows again, nothing counts as unsaved, and Save sends nothing.
    expect(box().getAttribute('aria-checked')).toBe('false');
    const save = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent === 'Save',
    );
    expect(save?.disabled).toBe(true);
    await submit(mounted.container);
    expect(saveSettingsPageAction).not.toHaveBeenCalled();
    // The edit is gone, not hidden: writable again, the field still shows the saved value and nothing is unsaved.
    await act(() => Promise.resolve(setLock(true)));
    expect(box().getAttribute('aria-checked')).toBe('false');
    expect(save?.disabled).toBe(true);
  });

  it('a writable one is unchanged: no lock, and Reset to default is offered', async () => {
    mounted = await mountForm(
      <SettingCard
        section="users"
        title="Profiles"
        fields={[{ ...spec(false), writable: true }]}
      />,
    );
    const box = document.querySelector<HTMLButtonElement>('button[role="checkbox"]')!;
    expect(box.hasAttribute('aria-disabled')).toBe(false);
    expect(
      document.querySelector(
        'button[aria-label="Reset Allow people to change their picture and name to default"]',
      ),
    ).not.toBeNull();
  });
});
