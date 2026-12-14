import type { Metadata } from 'next';

import { Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { getPeriodPolicy } from '@/lib/api-gl-periods';

import { BackToSettings } from '../_components/back-link';
import styles from '../_components/settings.module.css';
import admin from '../admin.module.css';
import { requireSection } from '../guard';
import { section } from '../section';
import { SectionError } from '../ui';
import { PeriodPolicyForm } from './period-policy-form';

export const metadata: Metadata = { title: 'Chart and periods defaults · Business OS' };
export const dynamic = 'force-dynamic';

export default async function BooksDefaultsPage() {
  const session = await requireSection('books-defaults');
  const policy = await section('view the period setting', () => getPeriodPolicy(session));

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Chart and periods defaults"
        description="What happens to a document dated in a closed period."
      />
      <div className={styles.column}>
        <Panel title="Documents dated in a closed month">
          {!policy.ok ? (
            <SectionError message={policy.message} />
          ) : (
            <PeriodPolicyForm policy={policy.data} />
          )}
        </Panel>
      </div>
    </Page>
  );
}
