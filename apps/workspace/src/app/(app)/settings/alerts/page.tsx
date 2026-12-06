import type { Metadata } from 'next';

import { Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { getAlertSettings } from '@/lib/api-alerts';

import { BackToSettings } from '../_components/back-link';
import styles from '../_components/settings.module.css';
import admin from '../admin.module.css';
import { requireSection } from '../guard';
import { section } from '../section';
import { SectionError } from '../ui';
import { AlertsForm, TestAlertButton } from './alerts-form';
import {
  ALERTS_DESCRIPTION,
  ALERTS_TITLE,
  DESTINATION_ENVIRONMENT,
  DESTINATION_LABEL,
  DESTINATION_NONE,
  DESTINATION_SETTINGS,
  TEST_NEEDS_WEBHOOK,
  TEST_PANEL_TEXT,
  TEST_PANEL_TITLE,
} from './copy';

export const metadata: Metadata = { title: 'Alerts · Business OS' };

const DESTINATION = {
  settings: DESTINATION_SETTINGS,
  environment: DESTINATION_ENVIRONMENT,
  none: DESTINATION_NONE,
} as const;

export default async function AlertsPage() {
  const session = await requireSection('alerts');
  const data = await section('view alert settings', () => getAlertSettings(session));

  return (
    <Page className={admin.page}>
      <BackToSettings />
      <PageHeader title={ALERTS_TITLE} description={ALERTS_DESCRIPTION} />
      <div className={styles.column}>
        {!data.ok ? (
          <SectionError message={data.message} />
        ) : (
          <>
            <Panel title="Discord">
              <p>
                {DESTINATION_LABEL}: {DESTINATION[data.data.webhookSource]}
              </p>
              <AlertsForm settings={data.data} />
            </Panel>
            <Panel title={TEST_PANEL_TITLE} description={TEST_PANEL_TEXT}>
              {data.data.webhookSource !== 'none' ? (
                <TestAlertButton />
              ) : (
                <p>{TEST_NEEDS_WEBHOOK}</p>
              )}
            </Panel>
          </>
        )}
      </div>
    </Page>
  );
}
