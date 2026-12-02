'use client';

import type { ReactNode } from 'react';

import { Button } from './button';
import { Dialog, DialogClose } from './dialog';
import styles from './capped-list.module.css';

export interface CappedListItem {
  key: string;
  content: ReactNode;
}

/**
 * A list that shows its first `limit` items in place and the whole list in a dialog behind "View all (n)", so a
 * card above a document keeps a bounded height however long its history grows. The dialog only reads; actions stay
 * on the card. Renders nothing for an empty list.
 */
export function CappedList({
  items,
  limit,
  title,
  className,
}: {
  items: readonly CappedListItem[];
  limit: number;
  /** The dialog's heading. */
  title: string;
  /** For the in-place list only; the dialog shows each item in full. */
  className?: string | undefined;
}) {
  if (items.length === 0) return null;
  const list = (shown: readonly CappedListItem[], cls: string | undefined) => (
    <ul className={[styles.list, cls].filter(Boolean).join(' ')}>
      {shown.map((item) => (
        <li key={item.key}>{item.content}</li>
      ))}
    </ul>
  );
  return (
    <>
      {list(items.slice(0, limit), className)}
      {items.length > limit ? (
        <Dialog
          trigger={
            <Button variant="tertiary" size="small" className={styles.viewAll}>
              View all ({items.length})
            </Button>
          }
          title={title}
          footer={
            <DialogClose asChild>
              <Button variant="secondary">Close</Button>
            </DialogClose>
          }
        >
          {list(items, undefined)}
        </Dialog>
      ) : null}
    </>
  );
}
