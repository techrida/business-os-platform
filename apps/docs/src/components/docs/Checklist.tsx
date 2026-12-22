'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import styles from './docs-components.module.css';

export interface ChecklistItem {
  id: string;
  title: string;
  href: string;
  summary: string;
}

export interface ChecklistProps {
  storageKey: string;
  items: ChecklistItem[];
}

export function Checklist({ storageKey, items }: ChecklistProps) {
  const fullKey = `bos-docs-checklist:${storageKey}`;
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(fullKey);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          setChecked(parsed as Record<string, boolean>);
        }
      }
    } catch {
      // Ignore storage errors (private browsing / quota)
    } finally {
      setHydrated(true);
    }
  }, [fullKey]);

  function toggleItem(id: string) {
    setChecked((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        window.localStorage.setItem(fullKey, JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }

  if (items.length === 0) return null;

  const completedCount = items.filter((item) => Boolean(checked[item.id])).length;
  const pct = Math.round((completedCount / items.length) * 100);

  return (
    <div className={styles.checklist}>
      <div className={styles.checklistProgress}>
        <span>
          {hydrated ? `${completedCount} of ${items.length} completed` : `${items.length} steps`}
        </span>
        <span>{hydrated ? `${pct}%` : 'Saved in browser'}</span>
      </div>

      <div
        className={styles.checklistBar}
        role="progressbar"
        aria-label="Checklist completion"
        aria-valuemin={0}
        aria-valuemax={items.length}
        aria-valuenow={hydrated ? completedCount : 0}
      >
        <div className={styles.checklistBarFill} style={{ width: `${hydrated ? pct : 0}%` }} />
      </div>

      <ul className={styles.checklistItems}>
        {items.map((item) => {
          const isDone = Boolean(checked[item.id]);
          const checkboxId = `chk-${storageKey}-${item.id}`;
          return (
            <li
              key={item.id}
              className={`${styles.checklistItem} ${isDone ? styles.checklistItemDone : ''}`}
            >
              <input
                id={checkboxId}
                type="checkbox"
                className={styles.checklistCheckbox}
                checked={isDone}
                aria-label={`Mark "${item.title}" complete`}
                onChange={() => toggleItem(item.id)}
              />
              <div className={styles.checklistContent}>
                <div className={styles.checklistTitleRow}>
                  <Link
                    href={item.href}
                    className={`${styles.checklistTitle} ${isDone ? styles.checklistTitleDone : ''}`}
                  >
                    {item.title}
                  </Link>
                </div>
                <p className={styles.checklistSummary}>{item.summary}</p>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
