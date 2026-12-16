import { describe, expect, it, vi } from 'vitest';

import type { Session } from '@/lib/session';

import type { PortalTodoSource } from './types';

const m = vi.hoisted(() => ({
  customer: vi.fn(),
  admin: vi.fn(),
  vendor: vi.fn(),
  broken: vi.fn(),
  second: vi.fn(),
  supply: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('./core', () => ({
  CORE_PORTAL_TODOS: [
    { id: 'one', audience: 'customer', load: m.customer },
    { id: 'admin', audience: 'customer', adminOnly: true, load: m.admin },
    { id: 'vendor', audience: 'vendor', load: m.vendor },
    { id: 'broken', audience: 'customer', load: m.broken },
    { id: 'two', audience: 'customer', load: m.second },
  ] satisfies PortalTodoSource[],
}));
vi.mock('./supply', () => ({
  SUPPLY_PORTAL_TODOS: [
    { id: 'supply.purchase-orders-to-acknowledge', audience: 'vendor', load: m.supply },
  ] satisfies PortalTodoSource[],
}));

const { loadPortalTodos, PORTAL_TODO_SOURCES } = await import('./sources');
const { CORE_PORTAL_TODOS: REAL_CORE } = await vi.importActual<typeof import('./core')>('./core');

const session = { orgKind: 'customer' } as Session;

function reset() {
  for (const fn of Object.values(m)) fn.mockReset();
  m.customer.mockResolvedValue([]);
  m.admin.mockResolvedValue([]);
  m.vendor.mockResolvedValue([]);
  m.broken.mockRejectedValue(new Error('down'));
  m.second.mockResolvedValue([]);
  m.supply.mockResolvedValue([]);
}

describe('portal to-do loader', () => {
  it('the registry lists the lane files in order', () => {
    const ids = REAL_CORE.map((s) => s.id);
    expect(ids).toEqual([
      'core.quotations-to-answer',
      'core.invoices-due',
      'core.change-requests-to-approve',
      'core.uat-to-sign',
      'core.rfqs-open',
      'core.bills-status',
    ]);
    for (const id of ids) expect(id).toMatch(/^core\./);
    expect(new Set(ids).size).toBe(ids.length);
    // Core first, then the supply lane (both mocked here); the other lanes are empty.
    expect(PORTAL_TODO_SOURCES.map((s) => s.id)).toEqual([
      'one',
      'admin',
      'vendor',
      'broken',
      'two',
      'commercial.contracts-to-sign',
      'supply.purchase-orders-to-acknowledge',
    ]);
  });

  it('audience and admin filter', async () => {
    reset();
    await loadPortalTodos(session, 'customer', false);
    expect(m.customer).toHaveBeenCalledTimes(1);
    expect(m.admin).not.toHaveBeenCalled();
    expect(m.vendor).not.toHaveBeenCalled();

    reset();
    await loadPortalTodos(session, 'customer', true);
    expect(m.customer).toHaveBeenCalledTimes(1);
    expect(m.admin).toHaveBeenCalledTimes(1);
    expect(m.vendor).not.toHaveBeenCalled();

    reset();
    await loadPortalTodos(session, 'vendor', false);
    expect(m.vendor).toHaveBeenCalledTimes(1);
    expect(m.customer).not.toHaveBeenCalled();
    expect(m.admin).not.toHaveBeenCalled();
  });

  it('a failing source is skipped, ids are prefixed, dated items come first', async () => {
    reset();
    m.customer.mockResolvedValue([
      { id: 'a', title: 'A', href: '/a', dueOn: null },
      { id: 'b', title: 'B', href: '/b', dueOn: '2026-12-09' },
    ]);
    m.second.mockResolvedValue([{ id: 'c', title: 'C', href: '/c', dueOn: '2026-12-06' }]);
    const items = await loadPortalTodos(session, 'customer', false);
    expect(items.map((i) => i.id)).toEqual(['two:c', 'one:b', 'one:a']);
  });
});
