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

export const metadata: Metadata = { title: 'Messages to customers and vendors · Business OS' };

export default async function OutboundMessagesSettingsPage() {
  const session = await requireSection('outbound-messages');
  const [customers, vendors] = await Promise.all([
    loadFields(session, [
      'outbound.payment_reminders',
      'outbound.payment_notices',
      'outbound.customer_statement',
      'outbound.contract_signing',
    ]),
    loadFields(session, ['outbound.vendor_emails', 'outbound.vendor_payment_status']),
  ]);
  const cards = [
    {
      title: 'Messages to customers',
      description: 'Emails and portal pages your customers get without anyone pressing Send.',
      result: customers,
    },
    {
      title: 'Messages to vendors',
      description: 'Emails and portal pages your vendors get without anyone pressing Send.',
      result: vendors,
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
        title="Messages to customers and vendors"
        description="Every switch is off in a new company. Only a person who administers settings can change one. Every change is recorded in the audit trail."
      />
      <div className={`${styles.column} ${styles.narrow}`}>
        {allFields.length > 0 ? (
          <SettingsForm section="outbound-messages" fields={allFields}>
            {cardNodes}
          </SettingsForm>
        ) : (
          cardNodes
        )}
      </div>
    </Page>
  );
}
