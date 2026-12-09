import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const session = { orgKind: 'staff' };
const requireStaffSession = vi.fn(() => Promise.resolve(session));
vi.mock('@/lib/bff', () => ({ requireStaffSession }));
const can = vi.fn();
vi.mock('@/lib/live-permissions', () => ({ getPermissionCheck: () => Promise.resolve(can) }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(url);
  },
}));

const { requireWarehouseAccess } = await import('./guard');

describe('warehouse access', () => {
  it('checks the live grant and keeps denied navigation in inventory', async () => {
    can.mockReturnValue(false);
    await expect(requireWarehouseAccess('/inventory/warehouses/1')).rejects.toThrow(
      '/inventory/items',
    );
    expect(requireStaffSession).toHaveBeenCalledWith('/inventory/warehouses/1');
    expect(can).toHaveBeenCalledWith('inventory.warehouse.manage');
    can.mockReturnValue(true);
    await expect(requireWarehouseAccess('/inventory/warehouses')).resolves.toBe(session);
  });
});
