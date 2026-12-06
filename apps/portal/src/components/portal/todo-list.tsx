import Link from 'next/link';

import type { PortalTodoItem } from '@/lib/home/types';

import styles from './todo-list.module.css';

/** The Home page's to-do list: a counted heading, then one row per item with its action link. */
export function TodoList({
  items,
  emptyText,
}: {
  items: readonly PortalTodoItem[];
  emptyText: string;
}): React.JSX.Element {
  return (
    <section className={styles.section} aria-labelledby="todo-heading">
      <h2 id="todo-heading" className={styles.heading}>
        To do ({items.length})
      </h2>
      {items.length === 0 ? (
        <p className={styles.empty}>{emptyText}</p>
      ) : (
        <ul className={styles.list}>
          {items.map((item) => {
            const action = item.action ?? 'Open';
            return (
              <li key={item.id} className={styles.item}>
                <span className={styles.text}>
                  <span>{item.title}</span>
                  {item.detail ? <span className={styles.detail}>{item.detail}</span> : null}
                </span>
                <Link
                  href={item.href}
                  prefetch={false}
                  className={styles.action}
                  aria-label={`${action}: ${item.title}`}
                >
                  {action}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
