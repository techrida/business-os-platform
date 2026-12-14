import Link from 'next/link';
import type { PeopleGapDto } from '@bos/contracts';
import { EmptyState } from '@/components/ui/empty-state';
import { GAP_TITLES, gapHref } from '../_lib/model';
import styles from './people.module.css';

export function GapsList({ gaps }: { gaps: readonly PeopleGapDto[] }) {
  if (!gaps.length) return <EmptyState title="Nothing to fix" />;
  return (
    <ul className={styles.gaps}>
      {gaps.map((gap, index) => (
        <li key={`${gap.kind}-${gap.employee?.id ?? 'none'}-${index}`}>
          <strong>{GAP_TITLES[gap.kind]}</strong>
          {gap.employee ? (
            <Link href={gapHref(gap)}>{gap.employee.displayName}</Link>
          ) : (
            <Link href={gapHref(gap)}>{GAP_TITLES[gap.kind]}</Link>
          )}
          <span className={styles.muted}>{gap.detail}</span>
        </li>
      ))}
    </ul>
  );
}
