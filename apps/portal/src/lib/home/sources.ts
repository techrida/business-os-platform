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

/**
 * Every to-do item for this person: their audience's sources (admin-only ones for the admin), ids
 * prefixed with the source id, dated items first by date, undated after in source order.
 */
export async function loadPortalTodos(
  session: Session,
  audience: 'customer' | 'vendor',
  isAdmin: boolean,
): Promise<PortalTodoItem[]> {
  const sources = PORTAL_TODO_SOURCES.filter(
    (s) => s.audience === audience && (s.adminOnly !== true || isAdmin),
  );
  // Settling all of them covers a source that throws even though its contract says it resolves [].
  const settled = await Promise.allSettled(
    sources.map((s) => Promise.resolve().then(() => s.load(session))),
  );
  const items = settled.flatMap((result, k) =>
    result.status === 'fulfilled'
      ? result.value.map((item) => ({ ...item, id: `${sources[k]?.id ?? ''}:${item.id}` }))
      : [],
  );
  const dated = items
    .filter((i) => i.dueOn)
    .sort((a, b) => (a.dueOn ?? '').localeCompare(b.dueOn ?? ''));
  return [...dated, ...items.filter((i) => !i.dueOn)];
}
