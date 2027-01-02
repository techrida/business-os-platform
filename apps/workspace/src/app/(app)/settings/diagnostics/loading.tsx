import { Page, PageHeader } from '@/components/ui/page';
import { Skeleton } from '@/components/ui/panel';

import admin from '../admin.module.css';
import styles from './diagnostics.module.css';

export default function DiagnosticsLoading() {
  return (
    <Page className={admin.page}>
      <PageHeader
        title="Testing diagnostics"
        description="Loading the restricted event timeline."
      />
      <div className={styles.column} aria-busy="true">
        <p className={styles.notice} role="status">
          Loading diagnostics
        </p>
        <Skeleton height={180} />
        <Skeleton height={72} />
        <Skeleton height={72} />
        <Skeleton height={72} />
      </div>
    </Page>
  );
}
