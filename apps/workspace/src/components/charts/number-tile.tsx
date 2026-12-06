import Link from 'next/link';

import type { Currency } from '@bos/contracts';

import { Card } from '@/components/ui/card';
import { money } from '@/lib/kernel-format';

import styles from './charts.module.css';

/** One figure per currency under a label; the whole tile opens `href` when given. */
export function NumberTile({
  label,
  values,
  href,
}: {
  label: string;
  values: readonly { currency: Currency | null; value: string }[];
  href?: string;
}) {
  const body = (
    <>
      <span className={styles.tileLabel}>{label}</span>
      {values.map((v) => (
        <span key={v.currency ?? 'count'} className={styles.tileValue}>
          {v.currency === null ? v.value : money(v.value, v.currency)}
        </span>
      ))}
    </>
  );
  return (
    <Card className={styles.tile}>
      {href === undefined ? (
        body
      ) : (
        <Link href={href} className={styles.tileLink}>
          {body}
        </Link>
      )}
    </Card>
  );
}
