import { type ReminderRules } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { HubDescription, HubLayout } from '@/components/ui/hub-layout';
import { getSetting } from '@/lib/api-admin';
import { getReminderPreview } from '@/lib/api-receivables';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';

import { ReminderEmailPreview } from './_components/reminder-email-preview';
import { ReminderRulesForm } from './_components/reminder-rules-form';
import styles from './_components/reminders.module.css';

export const metadata: Metadata = { title: 'Reminders' };
const HERE = '/receivables/reminders';

export default async function RemindersPage(): Promise<React.JSX.Element> {
  const session = await requireStaffSession(HERE);
  const can = await getPermissionCheck(session);
  if (!can('settings.finance.write') && !can('admin.settings.write')) {
    return (
      <HubLayout entryId="core.receivables" title="Reminders" activeHref={HERE} can={can}>
        <Alert tone="info" role="alert" title="Your roles do not include reminder settings">
          Reminder rules are for the finance team. Ask an administrator if you need access.
        </Alert>
      </HubLayout>
    );
  }
  const [setting, preview] = await Promise.all([
    getSetting(session, 'receivables.reminders').catch(() => null),
    getReminderPreview(session).catch(() => null),
  ]);
  return (
    <HubLayout entryId="core.receivables" title="Reminders" activeHref={HERE} can={can}>
      <HubDescription>
        Emails to customers about invoices that are due or overdue, and the call tasks they create.
      </HubDescription>
      {preview !== null && !preview.switchOn ? (
        <Alert tone="info" title="Reminder emails are switched off">
          Tasks are still created. An administrator can turn on “Payment reminders to customers” in
          Settings.
        </Alert>
      ) : null}
      {setting === null ? (
        <Alert
          tone="error"
          title="The reminder rules did not load"
          actions={<Link href={HERE}>Reload</Link>}
        >
          Try again in a moment.
        </Alert>
      ) : (
        <div className={styles.split}>
          <ReminderRulesForm rules={setting.value as ReminderRules} version={setting.version} />
          <ReminderEmailPreview preview={preview} />
        </div>
      )}
    </HubLayout>
  );
}
