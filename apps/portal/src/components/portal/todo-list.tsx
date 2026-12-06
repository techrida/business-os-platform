import type { PortalTodoItem } from '@/lib/home/types';

/** The Home page's to-do list: a counted heading, then one row per item with its action link. */
export function TodoList(_props: {
  items: readonly PortalTodoItem[];
  emptyText: string;
}): React.JSX.Element {
  throw new Error('not implemented');
}
