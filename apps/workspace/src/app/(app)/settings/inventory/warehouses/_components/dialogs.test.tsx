// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm, settle, submit } from '@/test/form-interactions';

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ usePathname: () => '/settings/inventory/warehouses' }));
vi.mock('../../../guard', () => ({ requireSection: vi.fn() }));
vi.mock('@/lib/api-warehouses', () => ({}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/components/ui/toast', () => ({ toast }));

const { WarehouseDialog, RetireWarehouseButton } = await import('./warehouse-dialog');
const { LocationStatusButton } = await import('./location-dialog');

const ID = '11111111-1111-4111-8111-111111111111';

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

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

const button = (label: string, root: ParentNode = document) =>
  [...root.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label,
  ) ?? null;
const dialog = () => document.querySelector('[role="dialog"], [role="alertdialog"]');
const labels = () =>
  [...document.querySelectorAll('label')].map((l) => l.textContent?.trim() ?? '');

describe('warehouse dialogs', () => {
  it('opens Add warehouse with empty fields and mutes Retire on the default warehouse', async () => {
    const view = await mountForm(<WarehouseDialog mode="create" />);
    expect(dialog()).toBeNull();
    await click(button('Add warehouse'));
    expect(dialog()?.textContent).toContain('Add warehouse');
    const text = labels().join(' | ');
    for (const label of [
      'Code',
      'Name',
      'Address',
      'City',
      'Country',
      'Make this the default warehouse',
    ]) {
      expect(text).toContain(label);
    }
    for (const name of ['code', 'name', 'line', 'city']) {
      expect(
        document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`)?.value,
      ).toBe('');
    }
    expect(button('Cancel', dialog()!)).not.toBeNull();
    expect(button('Save warehouse', dialog()!)).not.toBeNull();
    await view.unmount();
    document.body.innerHTML = '';

    const retire = await mountForm(
      <RetireWarehouseButton id={ID} label="MAIN Main" expectedVersion={1} isDefault />,
    );
    const muted = button('Retire');
    expect(muted?.getAttribute('aria-disabled')).toBe('true');
    expect(muted?.hasAttribute('disabled')).toBe(false);
    await click(muted);
    expect(dialog()).toBeNull();
    await retire.unmount();

    const fixed = await mountForm(
      <LocationStatusButton
        warehouseId={ID}
        location={{
          id: ID,
          code: 'TRANSIT',
          name: 'In transit',
          kind: 'transit',
          status: 'active',
          version: 1,
        }}
      />,
    );
    expect(fixed.container.innerHTML).toBe('');
    await fixed.unmount();
  });

  it('keeps a multi-line address in Edit, and keeps "make default" ticked after a refused save', async () => {
    const edit = await mountForm(
      <WarehouseDialog
        mode="edit"
        warehouse={{
          id: ID,
          code: 'WH2',
          name: 'Two',
          address: { line: 'Building 1\nDock 2', city: 'Kathmandu', country: 'NP' },
          isDefault: false,
          version: 1,
        }}
      />,
    );
    await click(button('Edit'));
    const line = document.querySelector('[name="line"]');
    expect(line).toBeInstanceOf(HTMLTextAreaElement);
    expect(new FormData(document.querySelector('form')!).get('line')).toBe('Building 1\nDock 2');
    await edit.unmount();
    document.body.innerHTML = '';

    const create = await mountForm(<WarehouseDialog mode="create" />);
    await click(button('Add warehouse'));
    const box = () => document.querySelector('button[role="checkbox"]');
    await click(box());
    expect(box()?.getAttribute('aria-checked')).toBe('true');
    // No code or name: the action refuses before calling the API, and React resets the form.
    await submit(document.body);
    await settle();
    expect(document.body.textContent).toContain('Enter a code.');
    expect(box()?.getAttribute('aria-checked')).toBe('true');
    expect(new FormData(document.querySelector('form')!).get('isDefault')).toBe('on');
    await create.unmount();
  });
});
