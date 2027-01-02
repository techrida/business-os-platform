'use client';

import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Page, PageHeader } from '@/components/ui/page';

import admin from '../admin.module.css';
import styles from './diagnostics.module.css';

export default function DiagnosticsError({ reset }: { error: Error; reset: () => void }) {
  return (
    <Page className={admin.page}>
      <PageHeader
        title="Testing diagnostics"
        description="Restricted event timeline and policy controls."
      />
      <div className={styles.column}>
        <Alert
          tone="error"
          role="alert"
          title="Diagnostics could not be loaded"
          actions={
            <Button variant="secondary" size="small" onClick={reset}>
              Try again
            </Button>
          }
        >
          The diagnostics screen did not load. This can happen when the session, the diagnostics
          store or the access audit is unavailable. Try again, or sign in again if it keeps failing.
        </Alert>
      </div>
    </Page>
  );
}
