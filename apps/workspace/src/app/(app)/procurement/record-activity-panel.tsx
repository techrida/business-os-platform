import type { RecordActivityRow } from '@bos/contracts';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { Panel } from '@/components/ui/panel';
import { when } from '@/lib/kernel-format';

import styles from './record-activity-panel.module.css';

export function RecordActivityPanel({
  title,
  result,
  what,
  retry,
}: {
  title: string;
  result: PromiseSettledResult<RecordActivityRow[]>;
  what: string;
  retry: string;
}): React.JSX.Element {
  return (
    <Panel title={title}>
      {result.status === 'rejected' ? (
        <Alert
          tone="error"
          role="alert"
          title={`The ${what} did not load`}
          actions={<Link href={retry}>Try again</Link>}
        >
          Try again in a moment.
        </Alert>
      ) : result.value.length === 0 ? (
        <EmptyState title="Nothing recorded yet." icon="file-text" headingLevel={3} />
      ) : (
        <ol className={styles.list}>
          {result.value.map((row) => (
            <li key={row.id} className={styles.item}>
              <time className={styles.time} dateTime={row.occurredAt}>
                {when(row.occurredAt, 'datetime')}
              </time>
              <span className={styles.who}>{row.actorName ?? 'System'}</span>
              <span className={styles.what}>{row.label}</span>
              {row.detail !== null ? <span className={styles.detail}>{row.detail}</span> : null}
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}
