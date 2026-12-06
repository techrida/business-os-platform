import type { Metadata } from 'next';

import { Page, PageHeader } from '@/components/ui/page';

import { BackToSettings } from '../_components/back-link';
import { loadFields } from '../_components/load-fields';
import { SettingCard } from '../_components/setting-card';
import { SettingsForm } from '../_components/settings-form';
import styles from '../_components/settings.module.css';
import admin from '../admin.module.css';
import { requireSection } from '../guard';
import { SectionError } from '../ui';

export const metadata: Metadata = { title: 'Purchasing · Business OS' };

export default async function PurchasingSettingsPage() {
  const session = await requireSection('purchasing');
  const [quotes, exemption, matching, terms, reminder, bands] = await Promise.all([
    loadFields(session, ['procurement.min_quotes']),
    loadFields(session, ['procurement.min_quotes.exempt_below_npr']),
    loadFields(session, [
      'procurement.match.qty_pct',
      'procurement.match.price_pct',
      'procurement.match.price_npr',
      'procurement.match.tax_npr',
    ]),
    loadFields(session, ['procurement.po_default_terms']),
    loadFields(session, ['procurement.po_ack_reminder_days']),
    loadFields(session, ['procurement.band.management_npr', 'procurement.band.founder_npr']),
  ]);
  const cards = [
    { title: 'Sourcing', result: quotes },
    {
      title: 'Three-quote exemption',
      description:
        'A purchase whose recommended total is at or below this amount needs only one quotation.',
      result: exemption,
    },
    {
      title: 'Bill matching tolerance',
      description: 'How far a supplier bill may differ from its purchase order before it is held.',
      result: matching,
    },
    {
      title: 'Purchase order terms',
      description: 'The terms and conditions a new purchase order starts with.',
      result: terms,
    },
    {
      title: 'Acknowledgement reminder',
      description:
        'When an issued purchase order that the vendor has not acknowledged is chased.',
      result: reminder,
    },
    {
      title: 'Approval bands',
      description: 'Totals above which a purchase commitment or payment needs more approval.',
      result: bands,
    },
  ];

  const allFields = cards.flatMap((c) => (c.result.ok ? c.result.data : []));
  const cardNodes = cards.map(({ title, description, result }) =>
    result.ok ? (
      <SettingCard
        key={title}
        title={title}
        {...(description ? { description } : {})}
        fields={result.data}
      />
    ) : (
      <SectionError key={title} message={result.message} />
    ),
  );

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader
        title="Purchasing"
        description="Sourcing, bill matching, purchase order terms and approval limits. Every change is recorded in the audit trail."
      />
      <div className={`${styles.column} ${styles.narrow}`}>
        {allFields.length > 0 ? (
          <SettingsForm section="purchasing" fields={allFields}>
            {cardNodes}
          </SettingsForm>
        ) : (
          cardNodes
        )}
      </div>
    </Page>
  );
}
