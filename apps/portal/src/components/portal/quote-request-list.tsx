import type { PortalDisplay, PortalQuoteRequest } from '@bos/contracts';

import { Badge } from '@/components/ui/badge';
import { displayFormat } from '@/lib/display';

import styles from './quote-request-list.module.css';

/** The customer's submitted quote requests, with the status they see: Requested or Quoted. */
export function QuoteRequestList({
  requests,
  display,
}: {
  requests: readonly PortalQuoteRequest[];
  display: PortalDisplay;
}) {
  const fmt = displayFormat(display);
  return (
    <ul className={styles.list}>
      {requests.map((request) => (
        <li key={request.id} className={styles.card}>
          <div className={styles.head}>
            <span className={styles.number}>{request.requestNumber}</span>
            <Badge tone={request.status === 'quoted' ? 'success' : 'info'}>
              {request.status === 'quoted' ? 'Quoted' : 'Requested'}
            </Badge>
            <time className={styles.date} dateTime={request.createdAt}>
              {fmt.day(request.createdAt.slice(0, 10))}
            </time>
          </div>
          <p className={styles.items}>
            {request.lines.map((line) => `${line.itemName} × ${line.quantity}`).join(' · ')}
          </p>
        </li>
      ))}
    </ul>
  );
}
