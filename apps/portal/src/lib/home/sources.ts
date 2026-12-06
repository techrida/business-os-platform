import type { Session } from '@/lib/session';

import { COMMERCIAL_PORTAL_TODOS } from './commercial';
import { CORE_PORTAL_TODOS } from './core';
import { FINANCE_PORTAL_TODOS } from './finance';
import { SUPPLY_PORTAL_TODOS } from './supply';
import type { PortalTodoItem, PortalTodoSource } from './types';

export const PORTAL_TODO_SOURCES: readonly PortalTodoSource[] = [
  ...CORE_PORTAL_TODOS,
  ...COMMERCIAL_PORTAL_TODOS,
  ...SUPPLY_PORTAL_TODOS,
  ...FINANCE_PORTAL_TODOS,
];

export async function loadPortalTodos(
  _session: Session,
  _audience: 'customer' | 'vendor',
  _isAdmin: boolean,
): Promise<PortalTodoItem[]> {
  throw new Error('not implemented');
}
