import { randomUUID } from 'node:crypto';

import type { Currency, InvoiceHoldDto, InvoiceHoldKind } from '@bos/contracts';
import type { CustomerDateFormat, NumberSystems } from '@bos/locale';

import { Badge } from '@/components/ui/badge';
import { CappedList } from '@/components/ui/capped-list';
import { Panel } from '@/components/ui/panel';
import { money, when } from '@/lib/kernel-format';

import styles from './hold-card.module.css';
import { OpenHoldDialog } from './open-hold-dialog';
import { ResolveHoldDialog } from './resolve-hold-dialog';

const KIND: Record<InvoiceHoldKind, string> = { dispute: 'Dispute', on_hold: 'On hold' };

/** Earlier holds shown on the card; the rest open from View all, so the card's height stays bounded. */
const HISTORY_SHOWN = 3;

/**
 * The invoice's hold (unit C24): the open dispute or on-hold with its reason, the resolved ones, and Put on hold or
 * Resolve. A role without `receivables.hold.manage` sees the card without a button.
 */
export function HoldCard({
  invoiceId,
  currency,
  holds,
  canManage,
  dateFormat,
  numberSystems,
  reloadHref,
}: {
  invoiceId: string;
  currency: Currency;
  holds: InvoiceHoldDto[];
  /** `can('receivables.hold.manage')` from the page. */
  canManage: boolean;
  dateFormat?: CustomerDateFormat | undefined;
  numberSystems?: NumberSystems | undefined;
  reloadHref: string;
}) {
  const open = holds.find((h) => h.status === 'open');
  const history = holds.filter((h) => h.status === 'resolved');

  return (
    <Panel
      title="Hold"
      actions={
        !canManage ? null : open === undefined ? (
          <OpenHoldDialog
            invoiceId={invoiceId}
            currency={currency}
            idempotencyKey={randomUUID()}
            reloadHref={reloadHref}
          />
        ) : (
          <ResolveHoldDialog
            invoiceId={invoiceId}
            holdId={open.id}
            expectedVersion={open.version}
            idempotencyKey={randomUUID()}
            reloadHref={reloadHref}
          />
        )
      }
    >
      <div className={styles.body}>
        {open !== undefined ? (
          <div className={styles.current}>
            <div className={styles.itemHead}>
              <Badge tone="warning">{KIND[open.kind]}</Badge>
            </div>
            <p className={styles.note}>{open.reason}</p>
            {open.amountDisputed !== null ? (
              <p className={styles.meta}>
                Amount in dispute: {money(open.amountDisputed, currency, numberSystems)}
              </p>
            ) : null}
            <p className={styles.meta}>
              Opened by {open.openedByName}, {when(open.openedAt, 'datetime', dateFormat)}
            </p>
          </div>
        ) : (
          <p className={styles.meta}>This invoice is not on hold.</p>
        )}
        {history.length > 0 ? (
          <section aria-label="Earlier holds" className={styles.earlier}>
            <h3 className={styles.heading}>Earlier holds</h3>
            <CappedList title="Earlier holds" limit={HISTORY_SHOWN} size="medium" items={history}>
              {(shown, inDialog) => (
                <ul
                  className={
                    // Notes are cut short only where View all shows them in full.
                    !inDialog && history.length > HISTORY_SHOWN
                      ? `${styles.earlierList} ${styles.clamped}`
                      : styles.earlierList
                  }
                >
                  {shown.map((h) => (
                    <li key={h.id}>
                      <div className={styles.item}>
                        <div className={styles.itemHead}>
                          <Badge tone="neutral">Resolved</Badge>
                          <span>{KIND[h.kind]}</span>
                        </div>
                        <p className={styles.note}>{h.reason}</p>
                        <p className={styles.note}>Resolution: {h.resolution}</p>
                        <p className={styles.meta}>
                          Resolved by {h.resolvedByName ?? 'Unnamed user'},{' '}
                          {when(h.resolvedAt ?? h.openedAt, 'datetime', dateFormat)}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </CappedList>
          </section>
        ) : null}
      </div>
    </Panel>
  );
}
