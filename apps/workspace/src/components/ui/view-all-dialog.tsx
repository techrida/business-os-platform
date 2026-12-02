'use client';

import type { ReactNode } from 'react';

import { Button } from './button';
import { Dialog, DialogClose } from './dialog';
import styles from './view-all-dialog.module.css';

/**
 * "View all (n)" for a card that lists only its first few entries: the whole list, as the caller renders it, in a
 * dialog with a fixed Close footer.
 */
export function ViewAllDialog({
  title,
  count,
  children,
}: {
  /** The dialog's heading, usually the card's title. */
  title: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <Dialog
      title={title}
      size="large"
      trigger={
        <Button variant="tertiary" size="small" className={styles.trigger}>
          View all ({count})
        </Button>
      }
      footer={
        <DialogClose asChild>
          <Button variant="secondary">Close</Button>
        </DialogClose>
      }
    >
      {children}
    </Dialog>
  );
}
