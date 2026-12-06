import type { Metadata } from 'next';
import type { ReactElement } from 'react';

import { Page, PageHeader } from '@/components/ui/page';

import { BackToSettings } from '../../_components/back-link';
import { loadFields } from '../../_components/load-fields';
import { SettingCard } from '../../_components/setting-card';
import { SettingsForm } from '../../_components/settings-form';
import styles from '../../_components/settings.module.css';
import admin from '../../admin.module.css';
import { requireSection } from '../../guard';
import { SectionError } from '../../ui';

export const metadata: Metadata = { title: 'Stock rules · Business OS' };

export default async function StockRulesSettingsPage(): Promise<ReactElement> {
  const session = await requireSection('inventory-rules');
  const [adjustments, counts] = await Promise.all([
    loadFields(session, ['inventory.adjustment.management_npr']),
    loadFields(session, ['inventory.count.blind_default']),
  ]);
  const cards = [
    {
      title: 'Stock adjustments',
      description:
        'Management approves every stock adjustment. Set an amount and Management approves only adjustments worth more than it.',
      result: adjustments,
    },
    {
      title: 'Stock counts',
      description:
        'How a new stock count starts. The person who reviews the count always sees both quantities.',
      result: counts,
    },
  ];

  const allFields = cards.flatMap((c) => (c.result.ok ? c.result.data : []));
  const cardNodes = cards.map(({ title, description, result }) =>
    result.ok ? (
      <SettingCard key={title} title={title} description={description} fields={result.data} />
    ) : (
      <SectionError key={title} message={result.message} />
    ),
  );

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Stock rules"
        description="Who approves stock adjustments and how counts are done. Every change is recorded in the audit trail."
      />
      <div className={`${styles.column} ${styles.narrow}`}>
        {allFields.length > 0 ? (
          <SettingsForm section="inventory-rules" fields={allFields}>
            {cardNodes}
          </SettingsForm>
        ) : (
          cardNodes
        )}
      </div>
    </Page>
  );
}
