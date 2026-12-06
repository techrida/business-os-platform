import type { PerformanceReviewStatus } from '@bos/contracts';

import { PERFORMANCE_REVIEW_STATUS_LABELS } from '../labels/performance';
import styles from './performance-admin.module.css';

// How far the reviews of a cycle are (P7 unit H24): one line per review status that has any. Server-safe.

const STATUSES = Object.keys(PERFORMANCE_REVIEW_STATUS_LABELS) as PerformanceReviewStatus[];

export function CycleProgress({
  progress,
}: {
  progress: Record<PerformanceReviewStatus, number>;
}): React.JSX.Element {
  const shown = STATUSES.filter((status) => progress[status] > 0);
  if (shown.length === 0) return <p className={styles.muted}>No reviews yet.</p>;
  return (
    <dl className={styles.row}>
      {shown.map((status) => (
        <div key={status}>
          <dt className={styles.muted}>{PERFORMANCE_REVIEW_STATUS_LABELS[status]}</dt>
          <dd>{progress[status]}</dd>
        </div>
      ))}
    </dl>
  );
}
