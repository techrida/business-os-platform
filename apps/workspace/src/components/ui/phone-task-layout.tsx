import Link from 'next/link';
import type { ReactNode } from 'react';

import { Icon } from './icon';
import styles from './phone-task-layout.module.css';

export interface PhoneTaskLayoutProps {
  title: string;
  backHref?: string | undefined;
  primaryAction: ReactNode;
  children: ReactNode;
}

/**
 * A one-task screen sized for a phone: a back link and the title on top, the body, and the primary action in a bar
 * that sticks to the bottom of the screen (on wider screens it sits under the body, aligned to the end).
 */
export function PhoneTaskLayout({
  title,
  backHref,
  primaryAction,
  children,
}: PhoneTaskLayoutProps) {
  return (
    <div className={styles.task}>
      <div className={styles.header}>
        {backHref ? (
          <Link href={backHref} className={styles.back} aria-label="Back">
            <Icon name="chevron-right" size={20} className={styles.backIcon} />
          </Link>
        ) : null}
        <h1 className={styles.title}>{title}</h1>
      </div>
      <div className={styles.body}>{children}</div>
      <div className={styles.actionBar}>{primaryAction}</div>
    </div>
  );
}
