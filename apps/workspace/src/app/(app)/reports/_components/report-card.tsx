import Link from 'next/link';

import { Card } from '@/components/ui/card';

import styles from './reports.module.css';

/** One report on the hub: its title opens it, its definition says what it shows. */
export function ReportCard({
  title,
  definition,
  href,
}: {
  title: string;
  definition: string;
  href: string;
}) {
  return (
    <Card className={styles.card}>
      <Link href={href} className={styles.cardLink}>
        {title}
      </Link>
      <p className={styles.cardText}>{definition}</p>
    </Card>
  );
}
