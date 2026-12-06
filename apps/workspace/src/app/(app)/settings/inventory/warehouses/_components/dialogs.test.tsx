// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { click, mountForm } from '@/test/form-interactions';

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
      expect(document.querySelector<HTMLInputElement>(`input[name="${name}"]`)?.value).toBe('');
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
});
