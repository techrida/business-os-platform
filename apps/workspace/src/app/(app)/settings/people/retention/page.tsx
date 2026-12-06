import type { Metadata } from 'next';

import { RetentionRowForm } from '@/components/people/retention/retention-row-form';
import { Page, PageHeader } from '@/components/ui/page';
import { getRetentionStatus } from '@/lib/api-people-retention';
import { lastRunText, RETENTION_CLASS_LABELS } from '@/lib/people-retention-text';

import { BackToSettings } from '../../_components/back-link';
import styles from '../../_components/settings.module.css';
import admin from '../../admin.module.css';
import { requireSection } from '../../guard';
import { section } from '../../section';
import { SectionError } from '../../ui';

export const metadata: Metadata = { title: 'Retention · Business OS' };

export default async function RetentionSettingsPage() {
  const session = await requireSection('people.retention');
  const loaded = await section('view the retention periods', () => getRetentionStatus(session));

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Retention"
        description="How long private data is kept. An empty period keeps everything and stops photos, locations and medical papers from being collected."
      />
      <div className={`${styles.column} ${styles.narrow}`}>
        {loaded.ok ? (
          loaded.data.classes.map((c) => (
            <RetentionRowForm
              // Keyed on the saved version, so a save remounts the row with the new value.
              key={`${c.dataClass}:${c.version ?? 'default'}`}
              dataClass={c.dataClass}
              label={RETENTION_CLASS_LABELS[c.dataClass]}
              months={c.months}
              version={c.version}
              lastRun={lastRunText(c.lastRun)}
            />
          ))
        ) : (
          <SectionError message={loaded.message} />
        )}
      </div>
    </Page>
  );
}
