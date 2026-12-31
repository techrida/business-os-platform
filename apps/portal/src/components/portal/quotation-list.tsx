import type { PortalDisplay, PortalQuotationListItem, PortalQuoteRequest } from '@bos/contracts';

import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import { displayFormat } from '@/lib/display';

import styles from './quotation.module.css';
import { displayStatus, STATUS_LOOK } from './quotation-status';

/**
 * The customer's quotations and open quote requests as one table: number, status, dates and total. Only the
 * fields of `PortalQuotationListItem` and `PortalQuoteRequest` are read. Open requests sit at the top with
 * a Requested badge and an Edit action; the number is a plain link (no prefetch), and the table scrolls
 * sideways inside its frame on a narrow screen instead of squeezing the columns.
 */
export function QuotationList({
  items,
  today,
  display,
  requests = [],
}: {
  items: readonly PortalQuotationListItem[];
  today: string;
  display?: PortalDisplay;
  requests?: readonly PortalQuoteRequest[];
}) {
  const { money, day: formatDay } = displayFormat(display);
  const hasRequests = requests.length > 0;
  return (
    <div className={styles.tableFrame}>
      <table className={styles.table}>
        <caption className={styles.visuallyHidden}>Your quotations</caption>
        <thead>
          <tr>
            <th scope="col">Quotation</th>
            <th scope="col">Status</th>
            <th scope="col">Issued</th>
            <th scope="col">Valid until</th>
            <th scope="col" className={styles.num}>
              Total
            </th>
            {hasRequests ? <th scope="col">Action</th> : null}
          </tr>
        </thead>
        <tbody>
          {requests.map((request) => (
            <tr key={`request-${request.id}`}>
              <th scope="row">
                <a className={styles.rowLink} href={`/quotations/request/${request.id}`}>
                  {request.requestNumber}
                </a>
                <span className={styles.revision}>
                  {' '}
                  {request.lines.length === 1 ? '1 item' : `${request.lines.length} items`}
                </span>
              </th>
              <td>
                <Badge tone="info">Requested</Badge>
              </td>
              <td className={styles.nowrap}>{formatDay(request.createdAt.slice(0, 10))}</td>
              <td className={styles.nowrap}>—</td>
              <td className={`${styles.num} ${styles.nowrap}`}>—</td>
              {hasRequests ? (
                <td>
                  <LinkButton
                    size="small"
                    variant="secondary"
                    href={`/quotations/request/${request.id}`}
                  >
                    Edit
                  </LinkButton>
                </td>
              ) : null}
            </tr>
          ))}
          {items.map((q) => {
            const look = STATUS_LOOK[displayStatus(q.status, q.validUntil, today)];
            return (
              <tr key={q.id}>
                <th scope="row">
                  <a className={styles.rowLink} href={`/quotations/${q.id}`}>
                    {q.number}
                    <span className={styles.revision}> Rev {q.revisionNo}</span>
                  </a>
                </th>
                <td>
                  <Badge tone={look.tone}>{look.label}</Badge>
                </td>
                <td className={styles.nowrap}>{formatDay(q.issueDate)}</td>
                <td className={styles.nowrap}>{formatDay(q.validUntil)}</td>
                <td className={`${styles.num} ${styles.nowrap}`}>{money(q.total, q.currency)}</td>
                {hasRequests ? (
                  <td>
                    <LinkButton size="small" variant="secondary" href={`/quotations/${q.id}`}>
                      View
                    </LinkButton>
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
