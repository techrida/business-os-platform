import type { ReactNode } from 'react';

import { Button } from './button';
import { Dialog, DialogClose, type DialogSize } from './dialog';
import styles from './capped-list.module.css';

/**
 * A list that shows its first `limit` items in place and the whole list in a dialog behind "View all (n)", so a
 * card keeps a bounded height however long its history grows. The caller renders the items its own way (a table,
 * a list) through `children`, once for the slice on the card and once for every item in the dialog. The dialog
 * only reads; actions stay on the card.
 *
 * No `'use client'`: a server page can pass `children` as a function because this renders on its side.
 */
export function CappedList<T>({
  items,
  limit,
  title,
  size = 'large',
  children,
}: {
  items: readonly T[];
  limit: number;
  /** The dialog's heading, usually the card's title. */
  title: string;
  size?: DialogSize | undefined;
  /** Renders a slice: `inDialog` is false for the items on the card and true for every item in the dialog. */
  children: (shown: readonly T[], inDialog: boolean) => ReactNode;
}) {
  return (
    <>
      {children(items.slice(0, limit), false)}
      {items.length > limit ? (
        <Dialog
          trigger={
            <Button variant="tertiary" size="small" className={styles.viewAll}>
              View all ({items.length})
            </Button>
          }
          title={title}
          size={size}
          footer={
            <DialogClose asChild>
              <Button variant="secondary">Close</Button>
            </DialogClose>
          }
        >
          {children(items, true)}
        </Dialog>
      ) : null}
    </>
  );
}
