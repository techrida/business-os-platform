import { randomUUID } from 'node:crypto';
import type { InvoiceReminderDto, InvoiceReminderSkipReason } from '@bos/contracts';
import type { CustomerDateFormat } from '@bos/locale';

import { Badge } from '@/components/ui/badge';
import { CappedList } from '@/components/ui/capped-list';
import { Panel } from '@/components/ui/panel';
import { when } from '@/lib/kernel-format';
import { SendReminderDialog } from './send-reminder-dialog';
import styles from './reminders-card.module.css';

export const SKIP_LABEL: Record<InvoiceReminderSkipReason, string> = {
  settled: 'Paid',
  on_hold: 'On hold',
  promise_open: 'Promise open',
  proof_pending: 'Proof waiting for review',
  opted_out: 'Customer opted out',
  no_recipient: 'No billing contact',
  superseded: 'A later step was due',
  switched_off: 'Reminders switched off',
};

export function stepLabel(stepKey: string): string {
  if (stepKey === 'manual') return 'By hand';
  if (stepKey === 'on_due') return 'On the due date';
  const match = /^(before|after)_(\d+)$/.exec(stepKey);
  if (!match) return stepKey;
  const n = Number(match[2]);
  return `${n} day${n === 1 ? '' : 's'} ${match[1]} due`;
}

export function RemindersCard({
  invoiceId,
  reminders,
  canSend,
  dateFormat,
  reloadHref,
}: {
  invoiceId: string;
  reminders: InvoiceReminderDto[];
  canSend: boolean;
  dateFormat?: CustomerDateFormat | undefined;
  reloadHref: string;
}) {
  return (
    <Panel
      title="Reminders"
      actions={
        canSend ? (
          <SendReminderDialog
            invoiceId={invoiceId}
            idempotencyKey={randomUUID()}
            reloadHref={reloadHref}
          />
        ) : null
      }
    >
      {reminders.length === 0 ? (
        <p className={styles.meta}>No reminders yet.</p>
      ) : (
        <CappedList items={reminders} limit={3} title="Reminders" size="medium">
          {(shown) => (
            <ul className={styles.earlierList}>
              {shown.map((r) => (
                <li key={r.id} className={styles.item}>
                  <dl className={styles.details}>
                    <div>
                      <dt>Date</dt>
                      <dd>{when(r.createdAt, 'datetime', dateFormat)}</dd>
                    </div>
                    <div>
                      <dt>Step</dt>
                      <dd>{stepLabel(r.stepKey)}</dd>
                    </div>
                    <div>
                      <dt>Result</dt>
                      <dd>
                        <Badge tone={r.state === 'sent' ? 'success' : 'neutral'}>
                          {r.state === 'sent' ? 'Sent' : 'Skipped'}
                        </Badge>
                        {r.skipReason !== null ? (
                          <p className={styles.note}>{SKIP_LABEL[r.skipReason]}</p>
                        ) : null}
                      </dd>
                    </div>
                    <div>
                      <dt>Sent to</dt>
                      <dd>
                        {r.recipients.length
                          ? r.recipients.map((x) => `${x.name} (${x.emailMasked})`).join(', ')
                          : '—'}
                        {r.sentByName !== null ? (
                          <p className={styles.meta}>By {r.sentByName}</p>
                        ) : null}
                        {r.overrideReason !== null ? (
                          <p className={styles.note}>Reason: {r.overrideReason}</p>
                        ) : null}
                      </dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
          )}
        </CappedList>
      )}
    </Panel>
  );
}
