import Link from 'next/link';

import { Button, LinkButton } from '@/components/ui/button';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { listQuoteRequests } from '@/lib/api-quote-requests';
import { when } from '@/lib/kernel-format';
import type { Session } from '@/lib/session';

import { dismissQuoteRequestAction } from './actions';
import styles from './requested-quotes.module.css';

/**
 * Open quote requests submitted in the customer portal, pinned at the top of /quotations. Staff either start a
 * quotation from one (which marks it converted on save) or dismiss it. A failed read hides the section rather
 * than breaking the quotations list.
 */
export async function RequestedQuotesSection({ session }: { session: Session }) {
  const requests = await listQuoteRequests(session).catch(() => []);
  const open = requests.filter((request) => request.status === 'requested');
  if (open.length === 0) return null;
  return (
    <Panel
      title={`Requested quotes (${open.length})`}
      description="Submitted in the customer portal. Create a quotation from one, or dismiss it."
    >
      <Table caption="Requested quotes" minWidth={640}>
        <thead>
          <tr>
            <Th>Request</Th>
            <Th>Customer</Th>
            <Th>Items</Th>
            <Th>Received</Th>
            <Th pinned>Action</Th>
          </tr>
        </thead>
        <tbody>
          {open.map((request) => (
            <tr key={request.id}>
              <Td>
                <Link
                  href={`/quotations/new?${new URLSearchParams({ quoteRequestId: request.id }).toString()}`}
                >
                  {request.requestNumber}
                </Link>
              </Td>
              <Td>{request.customerName}</Td>
              <Td>{request.lineCount}</Td>
              <Td nowrap>
                <time dateTime={request.createdAt}>{when(request.createdAt, 'date')}</time>
              </Td>
              <Td pinned>
                <div className={styles.actions}>
                  <LinkButton
                    size="small"
                    href={`/quotations/new?${new URLSearchParams({ quoteRequestId: request.id }).toString()}`}
                  >
                    Create quotation
                  </LinkButton>
                  <form noValidate action={dismissQuoteRequestAction}>
                    <input type="hidden" name="id" value={request.id} />
                    <Button type="submit" size="small" variant="secondary">
                      Dismiss
                    </Button>
                  </form>
                </div>
              </Td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Panel>
  );
}
