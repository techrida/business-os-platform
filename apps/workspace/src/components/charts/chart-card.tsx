import type { ReactNode } from 'react';

import { Card } from '@/components/ui/card';
import { Icon } from '@/components/ui/icon';
import { Tooltip } from '@/components/ui/tooltip';

import styles from './charts.module.css';

/** A report section: its title, a "What this shows" hint holding the definition, optional actions, then the chart. */
export function ChartCard({
  title,
  definition,
  actions,
  children,
}: {
  title: string;
  definition: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card as="section" className={styles.card}>
      <div className={styles.head}>
        <h2 className={styles.title}>{title}</h2>
        <Tooltip content={definition} side="top" align="start">
          <button type="button" className={styles.info} aria-label="What this shows">
            <Icon name="info" size={16} />
          </button>
        </Tooltip>
        {actions ? <div className={styles.actions}>{actions}</div> : null}
      </div>
      <p className="sr-only">{definition}</p>
      {children}
    </Card>
  );
}
