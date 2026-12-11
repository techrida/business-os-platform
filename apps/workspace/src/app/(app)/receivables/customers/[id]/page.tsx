import type { CustomerAdvance, InvoiceSettlement } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { kathmanduDateString, type NumberSystems } from '@bos/locale';

import { getCustomer } from '@/components/p2/customers/api';
import { isGuid } from '@/components/p2/customers/format';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { StatCard } from '@/components/ui/stat-card';
import { Table, Td, Th } from '@/components/ui/table';
import { failureOf } from '@/lib/api-kernel';
import { getCustomerAdvance, getCustomerStatement } from '@/lib/api-receivables';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { money, when } from '@/lib/kernel-format';
import { getPermissionCheck } from '@/lib/live-permissions';

import { isZeroAmount } from '../../_lib/aging';
import { settlementMeta } from '../../_lib/settlement';
import { daysText, statementFacts } from '../../_lib/statement';
import layout from '@/components/p3/list.module.css';
import styles from '../../receivables.module.css';
import { StatementButton } from './statement-button';

export const metadata: Metadata = { title: 'Customer statement · Business OS' };
export const dynamic = 'force-dynamic';

const AGING = '/receivables/aging';

function Problem({
  title,
  message,
  tone = 'error',
  reloadHref,
}: {
  title: string;
  message: string;
  tone?: 'error' | 'info';
  reloadHref?: string;
}) {
  return (
    <Page>
      <Breadcrumb items={[{ label: 'Receivables', href: AGING }, { label: 'Statement' }]} />
      <Alert
        tone={tone}
        role="alert"
        title={title}
        actions={
          reloadHref !== undefined ? <Link href={reloadHref}>Reload this statement</Link> : null
        }
      >
        {message}
      </Alert>
    </Page>
  );
}

function overdueText(days: number): string {
  return `${daysText(days)} overdue`;
}

/** Counts over the open items. Money totals are left to the table: the page never adds amounts. */
function StatementStats({ items }: { items: InvoiceSettlement[] }) {
  const facts = statementFacts(items);
  return (
    <section aria-label="Statement summary" className={layout.stats}>
      <StatCard label="Open items" icon="file-text" value={facts.open} />
      <StatCard
        label="Overdue items"
        icon="alert-triangle"
        tone={facts.overdue > 0 ? 'error' : 'success'}
        value={facts.overdue}
      />
      <StatCard
        label="Longest overdue"
        icon="calendar-days"
        tone={facts.longestOverdueDays > 0 ? 'warning' : 'success'}
        value={facts.longestOverdueDays > 0 ? daysText(facts.longestOverdueDays) : 'None'}
      />
    </section>
  );
}

function ItemsTable({
  items,
  numberSystems,
  invoiceLinks,
}: {
  items: InvoiceSettlement[];
  numberSystems: NumberSystems;
  invoiceLinks: boolean;
}) {
  return (
    <Table caption="Open items on this statement" minWidth={620}>
      <thead>
        <tr>
          <Th>Invoice</Th>
          <Th>Status</Th>
          <Th>Due date</Th>
          <Th align="end">Invoice total</Th>
          <Th align="end">Open amount</Th>
        </tr>
      </thead>
      <tbody>
        {items.map((item) => {
          const meta = settlementMeta(item.settlement);
          return (
            <tr key={item.invoiceId}>
              <Td>
                {invoiceLinks ? (
                  <Link
                    href={`/invoices/${encodeURIComponent(item.invoiceId)}`}
                    className={`${styles.number} ${styles.wrap}`}
                  >
                    {item.number}
                  </Link>
                ) : (
                  <span className={`${styles.number} ${styles.wrap}`}>{item.number}</span>
                )}
              </Td>
              <Td nowrap>
                <Badge tone={meta.tone}>{meta.label}</Badge>
              </Td>
              <Td>
                {item.dueDate !== null ? (
                  <time dateTime={item.dueDate}>{when(item.dueDate, 'date')}</time>
                ) : (
                  <span className={styles.quiet}>No due date</span>
                )}
                {item.daysOverdue > 0 ? (
                  <span className={`${styles.note} ${styles.late}`}>
                    {overdueText(item.daysOverdue)}
                  </span>
                ) : null}
              </Td>
              <Td align="end" nowrap>
                {money(item.total, item.currency, numberSystems)}
              </Td>
              <Td align="end" nowrap>
                <span className={styles.amount}>
                  {money(item.openAmount, item.currency, numberSystems)}
                </span>
              </Td>
            </tr>
          );
        })}
      </tbody>
    </Table>
  );
}

function AdvanceList({
  rows,
  numberSystems,
}: {
  rows: CustomerAdvance[];
  numberSystems: NumberSystems;
}) {
  const held = rows.filter((row) => !isZeroAmount(row.amount));
  if (held.length === 0) return <p className={styles.quiet}>This customer has no advance.</p>;
  return (
    <ul className={styles.advance}>
      {held.map((row) => (
        <li key={row.currency} className={styles.advanceItem}>
          <strong className={styles.advanceValue}>
            {money(row.amount, row.currency, numberSystems)}
          </strong>
          <span className={styles.quiet}>unallocated in {row.currency}</span>
        </li>
      ))}
    </ul>
  );
}

export default async function CustomerStatementPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const here = `/receivables/customers/${id}`;
  const session = await requireStaffSession(here);
  const numberSystemsRead = getNumberSystems();

  // A person without ar.read is told so without the page fetching anything for them.
  // The live grants decide (Settings > Access), not the role defaults.
  const can = await getPermissionCheck(session);
  if (!can('ar.read')) {
    return (
      <Problem
        tone="info"
        title="Your roles do not include receivables"
        message="Receivables are for the accounts and finance team. Ask an administrator if you need access."
      />
    );
  }

  if (!isGuid(id)) {
    return (
      <Problem title="That is not a customer" message="Open a customer from the aging report." />
    );
  }

  // The name and the advance are context: if either fails the statement still shows. Their
  // rejections are handled here, so one that settles after the statement fails is not unhandled.
  const advanceRequest = getCustomerAdvance(session, id).catch(() => null);
  const customerRequest = getCustomer(session, id).catch(() => null);

  let items: InvoiceSettlement[];
  try {
    items = await getCustomerStatement(session, id, { openOnly: true });
  } catch (err) {
    const f = failureOf(err);
    if (f.status === 404) {
      return (
        <Problem
          title="Customer not found"
          message="It may have been removed, or it is not in your area."
        />
      );
    }
    if (f.status === 403) {
      return (
        <Problem
          tone="info"
          title="Your roles do not include receivables"
          message="Receivables are for the accounts and finance team. Ask an administrator if you need access."
        />
      );
    }
    return <Problem title="The statement did not load" message={f.message} reloadHref={here} />;
  }

  const [advance, customer] = await Promise.all([advanceRequest, customerRequest]);
  const customerName = customer?.legalName ?? 'Customer details unavailable';

  const numberSystems = await numberSystemsRead;
  return (
    <Page>
      <Breadcrumb items={[{ label: 'Receivables', href: AGING }, { label: customerName }]} />
      <PageHeader
        title={customerName}
        description="Customer statement of open invoices and available advances."
        actions={
          <>
            <StatementButton customerId={id} today={kathmanduDateString(new Date())} />
            {can('payment.read') && (
              <LinkButton href="/payments" variant="secondary">
                View payments
              </LinkButton>
            )}
            {customer?.mergedIntoId === null && can('payment.record') && (
              <LinkButton href={`/payments/new?customerId=${encodeURIComponent(id)}`}>
                Record payment
              </LinkButton>
            )}
          </>
        }
      />

      {items.length > 0 ? <StatementStats items={items} /> : null}

      <div className={styles.stack}>
        <Panel title="Open items" description="Outstanding balances and due dates.">
          {items.length === 0 ? (
            <EmptyState icon="banknote" title="Nothing is open for this customer." headingLevel={3}>
              No invoice for this customer has an open amount.
            </EmptyState>
          ) : (
            <ItemsTable
              numberSystems={numberSystems}
              items={items}
              invoiceLinks={can('invoice.read')}
            />
          )}
        </Panel>

        <Panel
          as="aside"
          title="Customer advance"
          description="Money the customer has paid that is not yet allocated to an invoice."
        >
          {advance === null ? (
            <Alert tone="warning" role="status">
              The advance could not be loaded. Reload the page to try again.
            </Alert>
          ) : (
            <AdvanceList numberSystems={numberSystems} rows={advance} />
          )}
        </Panel>
      </div>
    </Page>
  );
}
