import type { StockIssueView } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { isGuid } from '@/components/p2/customers/format';
import { kathmanduToday } from '@/components/p2/quotations/eligibility';
import { StockStatusBadge } from '@/components/supply/stock-status-badge';
import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { FactList, Panel, type Fact } from '@/components/ui/panel';
import { CellTitle, Table, Td, Th } from '@/components/ui/table';
import { getStockIssue } from '@/lib/api-stock-issues';
import { listCostCenters } from '@/lib/api-procurement';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { money, when } from '@/lib/kernel-format';

import { IssueActions } from '../_components/issue-actions';
import { issueFailure } from '../_lib/failure';
import {
  ISSUE_PURPOSE_LABEL,
  ISSUES_PATH,
  NO_STOCK_ACCESS,
  issueHeading,
  quantityText,
} from '../_lib/model';

export const metadata: Metadata = { title: 'Issue · Business OS' };
export const dynamic = 'force-dynamic';

export default async function StockIssuePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isGuid(id)) notFound();
  const session = await requireStaffSession(`${ISSUES_PATH}/${id}`);
  const can = await getPermissionCheck(session);
  if (!can('inventory.stock.read')) {
    return (
      <Page width="narrow">
        <Breadcrumb items={[{ label: 'Issues', href: ISSUES_PATH }, { label: 'Issue' }]} />
        <Alert tone="info" role="status" title={NO_STOCK_ACCESS}>
          Ask an administrator if you need to see stock.
        </Alert>
      </Page>
    );
  }

  let view: StockIssueView;
  try {
    view = await getStockIssue(session, id);
  } catch (error) {
    const failure = issueFailure(error, 'load');
    if (failure.status === 404) notFound();
    return (
      <Page width="narrow">
        <Breadcrumb items={[{ label: 'Issues', href: ISSUES_PATH }, { label: 'Issue' }]} />
        <Alert
          tone="error"
          role="alert"
          title="The issue did not load"
          actions={<Link href={`${ISSUES_PATH}/${id}`}>Try again</Link>}
        >
          {failure.message}
        </Alert>
      </Page>
    );
  }

  let costCenterLabel = 'None';
  if (view.costCenterId) {
    try {
      const centers = await listCostCenters(session);
      const center = centers.find((candidate) => candidate.id === view.costCenterId);
      costCenterLabel = center ? `${center.code} ${center.name}` : 'None';
    } catch {
      costCenterLabel = 'Unavailable';
    }
  }

  const heading = issueHeading(view);
  const showCost = 'costNpr' in (view.lines[0] ?? {});
  const facts: Fact[] = [
    { key: 'purpose', label: 'Purpose', value: ISSUE_PURPOSE_LABEL[view.purpose] },
    {
      key: 'project',
      label: 'Project',
      value:
        view.projectId && view.projectName ? (
          <Link href={`/projects/${view.projectId}`}>{view.projectName}</Link>
        ) : (
          'None'
        ),
    },
    { key: 'department', label: 'Department', value: view.departmentName },
    { key: 'cost-center', label: 'Cost centre', value: costCenterLabel },
    { key: 'warehouse', label: 'Warehouse', value: view.warehouseCode },
    {
      key: 'date',
      label: 'Date',
      value: view.occurredOn ? when(view.occurredOn, 'date') : 'Not posted',
    },
    { key: 'reason', label: 'Reason', value: view.reason || 'None', wide: true },
  ];

  const undone = view.lines.some((line) => Number(line.reversedQuantity) > 0);
  return (
    <Page>
      <Breadcrumb items={[{ label: 'Issues', href: ISSUES_PATH }, { label: heading }]} />
      <PageHeader
        title={heading}
        status={<StockStatusBadge kind="issue" status={view.status} />}
        description={
          ISSUE_PURPOSE_LABEL[view.purpose] + (view.projectName ? ` · ${view.projectName}` : '')
        }
        actions={<IssueActions view={view} today={kathmanduToday()} />}
      />
      {view.reversesIssueId ? (
        <Alert
          tone="info"
          title={`This puts back the stock of ${view.reversesIssueNumber ?? 'the original issue'}.`}
        >
          <Link href={`${ISSUES_PATH}/${view.reversesIssueId}`}>
            Open {view.reversesIssueNumber ?? 'original issue'}
          </Link>
          {view.reason ? ` · ${view.reason}` : null}
        </Alert>
      ) : null}
      {undone ? (
        <Alert tone="info" title="This issue was undone.">
          The reversal is recorded as a separate issue.
        </Alert>
      ) : null}
      <Panel title="Details">
        <FactList facts={facts} />
      </Panel>
      <Panel title="Lines">
        {view.lines.length === 0 ? (
          <EmptyState title="No issue lines">This draft has no lines.</EmptyState>
        ) : (
          <Table caption="Issue lines" minWidth={showCost ? 900 : 800}>
            <thead>
              <tr>
                <Th>Item</Th>
                <Th>Location</Th>
                <Th>Batch</Th>
                <Th>Serials</Th>
                <Th align="end">Quantity</Th>
                {showCost ? <Th align="end">Cost</Th> : null}
              </tr>
            </thead>
            <tbody>
              {view.lines.map((line) => (
                <tr key={line.id}>
                  <Th scope="row">
                    <CellTitle title={line.itemCode} meta={line.itemName} />
                  </Th>
                  <Td>{line.locationCode}</Td>
                  <Td>{line.batchNo ?? ''}</Td>
                  <Td>{line.serials.map((serial) => serial.serialNo).join(', ')}</Td>
                  <Td align="end">
                    {quantityText(line.quantity)} {line.unitCode}
                  </Td>
                  {showCost ? (
                    <Td align="end">
                      {line.costNpr != null ? money(line.costNpr) : 'Set when posted'}
                    </Td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Panel>
    </Page>
  );
}
