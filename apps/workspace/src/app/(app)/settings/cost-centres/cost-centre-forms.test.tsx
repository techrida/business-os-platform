// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '@/lib/api';
import type { Session } from '@/lib/session';
import { click, fill, mountForm, submit } from '@/test/form-interactions';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const session = { accessToken: 't', orgKind: 'staff', roles: ['founder'] } as Session;
vi.mock('../guard', () => ({ requireSection: vi.fn(() => Promise.resolve(session)) }));
const mocks = vi.hoisted(() => ({
  createCostCentre: vi.fn(),
  updateCostCentre: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock('@/lib/api-cost-centres', () => mocks);
vi.mock('@/components/ui/toast', () => ({ toast: { success: mocks.success, error: mocks.error } }));

const { ActivateButton, DeactivateButton, NewCostCentreButton, RenameableCostCentreName } =
  await import('./cost-centre-forms');

const ID = '11111111-1111-4111-8111-111111111111';
const ROW = { id: ID, code: 'OPS', name: 'Operations', active: true };

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

async function settle() {
  for (let i = 0; i < 4; i += 1) await act(() => Promise.resolve());
}

const button = (label: string, root: ParentNode = document) =>
  [...root.querySelectorAll('button')].find(
    (b) => b.textContent === label || b.getAttribute('aria-label') === label,
  ) ?? null;
const dialog = () => document.querySelector('[role="dialog"], [role="alertdialog"]');
const dialogButton = (label: string) => {
  const open = dialog();
  return open ? button(label, open) : null;
};
const input = (name: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"]`);

async function addThroughDialog(code: string, name: string) {
  await fill(input('code'), code);
  await fill(input('name'), name);
  await submit(document.body);
  await settle();
}

describe('new cost centre', () => {
  it('opens a dialog from New cost centre, adds on Create, toasts and closes', async () => {
    mocks.createCostCentre.mockResolvedValue(ROW);
    const view = await mountForm(<NewCostCentreButton />);
    expect(dialog()).toBeNull();

    await click(button('New cost centre'));
    expect(dialog()?.textContent).toContain('New cost centre');
    expect(dialogButton('Create')).not.toBeNull();
    await addThroughDialog('OPS', 'Operations');

    expect(mocks.createCostCentre).toHaveBeenCalledWith(
      session,
      { code: 'OPS', name: 'Operations' },
      expect.any(String),
    );
    expect(mocks.success).toHaveBeenCalledWith('Added OPS Operations.');
    expect(dialog()).toBeNull();
    await view.unmount();
  });

  it('keeps the dialog open with the message under Code when the code is already used', async () => {
    mocks.createCostCentre.mockRejectedValue(new ApiError(409, 'conflict'));
    const view = await mountForm(<NewCostCentreButton />);
    await click(button('New cost centre'));
    await addThroughDialog('OPS', 'Operations');

    expect(dialog()).not.toBeNull();
    expect(dialog()?.textContent).toContain('That code is already used');
    expect(input('code')?.value).toBe('OPS');
    expect(input('code')?.getAttribute('aria-invalid')).toBe('true');
    expect(input('name')?.value).toBe('Operations');
    expect(mocks.success).not.toHaveBeenCalled();
    await view.unmount();
  });

  it('sends the same key again after a refused add and a new key the next time the dialog opens', async () => {
    mocks.createCostCentre
      .mockRejectedValueOnce(new ApiError(409, 'conflict'))
      .mockResolvedValue(ROW);
    const view = await mountForm(<NewCostCentreButton />);

    await click(button('New cost centre'));
    await addThroughDialog('OPS', 'Operations');
    expect(dialog()).not.toBeNull();
    await submit(document.body);
    await settle();
    expect(dialog()).toBeNull();

    await click(button('New cost centre'));
    expect(input('code')?.value).toBe('');
    await addThroughDialog('FIN', 'Finance');

    const keys = mocks.createCostCentre.mock.calls.map((call) => call[2] as string);
    expect(keys).toHaveLength(3);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    await view.unmount();
  });
});

describe('rename', () => {
  it('renames inline, toasts and closes; Cancel restores the name', async () => {
    mocks.updateCostCentre.mockResolvedValue({ ...ROW, name: 'Ops' });
    const view = await mountForm(<RenameableCostCentreName id={ID} code="OPS" name="Operations" />);

    await click(button('Rename OPS Operations'));
    const field = view.container.querySelector<HTMLInputElement>('input[name="name"]');
    expect(field?.value).toBe('Operations');
    expect(field?.maxLength).toBe(200);
    expect(document.activeElement).toBe(field);
    const label = view.container.querySelector(`label[for="${field?.id}"]`);
    expect(label?.textContent).toBe('New name for OPS Operations');

    await click(button('Cancel', view.container));
    expect(view.container.querySelector('form')).toBeNull();
    expect(view.container.textContent).toContain('Operations');

    await click(button('Rename OPS Operations'));
    await fill(view.container.querySelector('input[name="name"]'), 'Ops');
    await submit(view.container);
    await settle();

    expect(mocks.updateCostCentre).toHaveBeenCalledWith(
      session,
      ID,
      { name: 'Ops' },
      expect.any(String),
    );
    expect(mocks.success).toHaveBeenCalledWith('Renamed to Ops.');
    expect(view.container.querySelector('form')).toBeNull();
    await view.unmount();
  });
});

describe('deactivate and activate', () => {
  it('asks before deactivating, says requests keep the name, and Cancel changes nothing', async () => {
    const view = await mountForm(<DeactivateButton id={ID} label="OPS Operations" />);
    await click(button('Deactivate OPS Operations'));

    expect(dialog()?.textContent).toContain('Deactivate OPS Operations?');
    expect(dialog()?.textContent).toContain('Requests that already use it keep showing its name');

    await click(dialogButton('Cancel'));
    await settle();
    expect(mocks.updateCostCentre).not.toHaveBeenCalled();
    expect(dialog()).toBeNull();
    await view.unmount();
  });

  it('deactivates on confirm and activates in one click', async () => {
    mocks.updateCostCentre.mockResolvedValueOnce({ ...ROW, active: false });
    const off = await mountForm(<DeactivateButton id={ID} label="OPS Operations" />);
    await click(button('Deactivate OPS Operations'));
    await click(dialogButton('Deactivate cost centre'));
    await settle();

    expect(mocks.updateCostCentre).toHaveBeenLastCalledWith(
      session,
      ID,
      { active: false },
      expect.any(String),
    );
    expect(mocks.success).toHaveBeenCalledWith('Deactivated OPS Operations.');
    expect(dialog()).toBeNull();
    await off.unmount();

    mocks.updateCostCentre.mockResolvedValueOnce({ ...ROW, active: true });
    const on = await mountForm(<ActivateButton id={ID} label="OPS Operations" />);
    await click(button('Activate OPS Operations'));
    await settle();

    expect(mocks.updateCostCentre).toHaveBeenLastCalledWith(
      session,
      ID,
      { active: true },
      expect.any(String),
    );
    expect(mocks.success).toHaveBeenCalledWith('Activated OPS Operations.');
    await on.unmount();
  });
});
