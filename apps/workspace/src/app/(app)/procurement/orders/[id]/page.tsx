import { randomUUID } from 'node:crypto';

import { type PoStatus, trimPercent } from '@bos/contracts';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { NumberSystems } from '@bos/locale';

import { isGuid } from '@/components/p2/customers/format';
import { DeliveryNoticesPanel } from '@/components/supply/delivery-notices-panel';
import { PoAcknowledgementPanel } from '@/components/supply/po-acknowledgement-panel';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { LinkButton } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Breadcrumb, Page, PageHeader } from '@/components/ui/page';
import { FactList, Panel, type Fact } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { ViewDocument } from '@/components/ui/view-document';
import { RecordComments } from '@/components/ui/record-comments/record-comments';
import {
  getPoProgress,
  getPurchaseOrder,
  listPoVersions,
  type PoProgress,
  type PoProgressLine,
  type PoVersion,
  type PurchaseOrder,
} from '@/lib/api-purchase-orders';
import { requireStaffSession } from '@/lib/bff';
import { getNumberSystems } from '@/lib/display-settings';
import { getGrants } from '@/lib/grants';
import { getPermissionCheck } from '@/lib/live-permissions';
import { getPurchaseOrderActivity } from '@/lib/api-record-activity';
import { getVendor } from '@/lib/api-vendors';
import { when } from '@/lib/kernel-format';

import { ApprovalHistory, loadApproval } from '../../../payables/_components/approval-history';
import layout from '../../procurement.module.css';
import { loadVendors, vendorName } from '../../rfqs/_lib/vendors';
import {
  AmendDialog,
  ChangeVendorDialog,
  IssueDialog,
  ReasonDialog,
  RecreateDialog,
} from '../_components/order-actions';
import { poFailure, VENDOR_CHANGE_NOT_DRAFT } from '../_lib/failure';
import {
  bandText,
  orderActions,
  PO_STATUS_LABEL,
  poGrants,
  poMoney,
  primaryOrderAction,
  qtyText,
} from '../_lib/model';
import styles from '../orders.module.css';
import { receiveAction } from './receive-action';
import { TermsPanel } from './terms-panel';
import { BlockedVendorBanner } from '../../blocked-vendor-banner';
import { RecordActivityPanel } from '../../record-activity-panel';

export const metadata: Metadata = { title: 'Purchase order · Business OS' };
export const dynamic = 'force-dynamic';

/** Statuses whose current version still takes the vendor's answer (unit S07), as the API's rule. */
const ACKNOWLEDGEABLE_STATUSES: readonly PoStatus[] = [
  'issued',
  'partially_received',
  'amendment_pending',
];

/**
 * A part of the order the API keeps from this reader: an approver who opens the order they approve sees its details
 * and lines only, and gets a 403 (no order grant) or a 404 (a grant that does not reach the order) for the rest. The
 * order itself loaded, so the part is left out quietly rather than shown as a failure.
 */
function closedToReader(result: PromiseSettledResult<unknown>): boolean {
  if (result.status === 'fulfilled') return false;
  const { status } = poFailure(result.reason, 'load');
  return status === 403 || status === 404;
}

/**
 * The approval to show as the order's history (R6Q22): the waiting change of vendor if there is one, else the current
 * version's approval. An older version's approval is not shown as this order's. Versions the person may not read give none.
 */
function approvalRequestOf(
  po: PurchaseOrder,
  versions: PromiseSettledResult<PoVersion[]>,
): string | null {
  if (po.pendingVendorChange) return po.pendingVendorChange.approvalRequestId;
  if (versions.status !== 'fulfilled') return null;
  return versions.value.find((v) => v.version === po.currentVersion)?.approvalRequestId ?? null;
}

function PanelProblem({ what, err, retry }: { what: string; err: unknown; retry: string }) {
  const f = poFailure(err, 'load');
  return (
    <Alert
      tone="error"
      role="alert"
      title={`The ${what} did not load`}
      actions={<Link href={retry}>Try again</Link>}
    >
      {f.message}
    </Alert>
  );
}

function Lines({
  po,
  progress,
  numberSystems,
}: {
  po: PurchaseOrder;
  progress: PromiseSettledResult<PoProgress>;
  numberSystems: NumberSystems;
}) {
  const byLine = new Map<string, PoProgressLine>();
  if (progress.status === 'fulfilled') {
    for (const l of progress.value.lines) byLine.set(l.poLineId, l);
  }
  // A draft from an approved commitment gets its lines at issue, copied from the approved quotation: until then
  // the API sends those lines as `proposedLines`, shown read-only as what the order will be issued with.
  const proposed = po.lines.length === 0 && (po.proposedLines?.length ?? 0) > 0;
  const lines = proposed ? (po.proposedLines ?? []) : po.lines;
  const withProgress = progress.status === 'fulfilled' && !proposed;
  return (
    <Panel
      className={styles.tablePanel}
      title="Lines"
      description={
        proposed
          ? 'The lines of the approved quotation. They are written to the order when it is issued. Amounts are as the server worked them out.'
          : withProgress
            ? 'What was ordered, what has arrived, and what is still open. Amounts are as the server worked them out.'
            : 'What was ordered. Amounts are as the server worked them out.'
      }
    >
      {lines.length === 0 ? (
        <EmptyState title="This order has no lines." icon="file-text" headingLevel={3}>
          {po.status === 'draft'
            ? 'The lines of the approved quotation are copied in when the order is issued.'
            : 'No lines were ordered.'}
        </EmptyState>
      ) : (
        <Table
          className={layout.panelTable ?? ''}
          caption="Purchase order lines"
          minWidth={withProgress ? 980 : 720}
        >
          <thead>
            <tr>
              <Th>#</Th>
              <Th>Item</Th>
              <Th align="end">Ordered</Th>
              {withProgress ? (
                <>
                  <Th align="end">Received</Th>
                  <Th align="end">Waiting in drafts</Th>
                  <Th align="end">Still open</Th>
                </>
              ) : null}
              <Th align="end">Unit price</Th>
              <Th align="end">Tax</Th>
              <Th align="end">Line total</Th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => {
              const p = byLine.get(l.id);
              return (
                <tr key={l.id}>
                  <Td nowrap>{l.lineNo}</Td>
                  <Td>
                    <span className={styles.long}>{l.description}</span>
                    <span className={styles.note}>
                      {' '}
                      {l.kind === 'service' ? 'Service' : 'Goods'}
                      {l.requiresSerials ? ', serial numbers tracked' : ''}
                    </span>
                    {l.itemCode !== undefined ? (
                      <span className={styles.note}> Item {l.itemCode}</span>
                    ) : null}
                  </Td>
                  <Td align="end" nowrap>
                    <span className={styles.numeric}>
                      {qtyText(l.orderedQuantity)} {l.uom}
                    </span>
                    {l.cancelledQuantity !== '0.0000' ? (
                      <span className={styles.note}>
                        {' '}
                        ({qtyText(l.cancelledQuantity)} cancelled)
                      </span>
                    ) : null}
                  </Td>
                  {withProgress ? (
                    <>
                      <Td align="end" nowrap>
                        <span className={styles.numeric}>
                          {qtyText(p?.receivedQuantity ?? '0')}
                        </span>
                      </Td>
                      <Td align="end" nowrap>
                        <span className={styles.numeric}>{qtyText(p?.pendingQuantity ?? '0')}</span>
                      </Td>
                      <Td align="end" nowrap>
                        <span className={styles.numeric}>{qtyText(p?.openQuantity ?? '0')}</span>
                      </Td>
                    </>
                  ) : null}
                  <Td align="end" nowrap>
                    <span className={styles.numeric}>
                      {poMoney(l.unitPrice, po.currency, numberSystems)}
                    </span>
                  </Td>
                  <Td align="end" nowrap>
                    <span className={styles.numeric}>
                      {poMoney(l.taxAmount, po.currency, numberSystems)}
                    </span>
                  </Td>
                  <Td align="end" nowrap>
                    <span className={styles.numeric}>
                      {poMoney(l.lineTotal, po.currency, numberSystems)}
                    </span>
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
      {progress.status === 'rejected' && !closedToReader(progress) ? (
        <PanelProblem
          what="receipt progress"
          err={progress.reason as unknown}
          retry={`/procurement/orders/${po.id}`}
        />
      ) : null}
    </Panel>
  );
}

function Versions({
  po,
  result,
  here,
  numberSystems,
  mayRetryPdf,
}: {
  po: PurchaseOrder;
  result: PromiseSettledResult<PoVersion[]>;
  here: string;
  numberSystems: NumberSystems;
  /** Retry on a PDF render that was given up: the API needs procurement.po.issue, as for the download itself. */
  mayRetryPdf: boolean;
}) {
  return (
    <Panel
      className={styles.tablePanel}
      title="Versions"
      description="Every issued version stays as it was. Each has its own PDF."
    >
      {result.status === 'rejected' ? (
        <PanelProblem what="versions" err={result.reason as unknown} retry={here} />
      ) : result.value.length === 0 ? (
        <EmptyState title="Not issued yet." icon="file-text" headingLevel={3}>
          Version 1 and its PDF appear when the order is issued.
        </EmptyState>
      ) : (
        <Table className={layout.panelTable ?? ''} caption="Purchase order versions" minWidth={720}>
          <thead>
            <tr>
              <Th align="end">Version</Th>
              <Th>Why</Th>
              <Th align="end">Total</Th>
              <Th align="end">Total in NPR</Th>
              <Th>Band</Th>
              <Th>Issued</Th>
              <Th>PDF</Th>
            </tr>
          </thead>
          <tbody>
            {[...result.value].reverse().map((v) => (
              <tr key={v.id}>
                <Td align="end" nowrap>
                  v{v.version}
                  {v.version === po.currentVersion ? <Badge tone="info"> Current</Badge> : null}
                </Td>
                <Td>
                  {v.reason !== null ? (
                    <span className={styles.long}>{v.reason}</span>
                  ) : (
                    <span className={styles.quiet}>First issue</span>
                  )}
                </Td>
                <Td align="end" nowrap>
                  <span className={styles.numeric}>
                    {poMoney(v.total, po.currency, numberSystems)}
                  </span>
                </Td>
                <Td align="end" nowrap>
                  <span className={styles.numeric}>
                    {poMoney(v.totalNpr, 'NPR', numberSystems)}
                  </span>
                </Td>
                <Td nowrap>{bandText(v.band)}</Td>
                <Td nowrap>
                  <time dateTime={v.createdAt}>{when(v.createdAt)}</time>
                </Td>
                <Td nowrap>
                  <ViewDocument
                    name={`${po.number.replaceAll('/', '-')}-v${v.version}.pdf`}
                    previewUrl={`/procurement/orders/${encodeURIComponent(po.id)}/versions/${v.version}/document/preview`}
                    downloadUrl={`/procurement/orders/${encodeURIComponent(po.id)}/versions/${v.version}/document`}
                    label="View PDF"
                    variant="link"
                    withDownload
                    downloadInApp
                    pollWhilePreparing
                    retryUrl={
                      mayRetryPdf
                        ? `/procurement/orders/${encodeURIComponent(po.id)}/versions/${v.version}/document/retry`
                        : undefined
                    }
                    context={`of version ${v.version}`}
                  />
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Panel>
  );
}

export default async function PurchaseOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // An id that is not a GUID cannot be a purchase order, so it never reaches the API.
  if (!isGuid(id)) notFound();
  const here = `/procurement/orders/${id}`;
  const session = await requireStaffSession(here);
  const numberSystemsRead = getNumberSystems();

  let po: PurchaseOrder;
  try {
    po = await getPurchaseOrder(session, id);
  } catch (err) {
    const f = poFailure(err, 'load');
    if (f.status === 404) notFound();
    return (
      <Page width="narrow">
        <Breadcrumb
          items={[
            { label: 'Purchase orders', href: '/procurement/orders' },
            { label: 'Purchase order' },
          ]}
        />
        <Alert
          tone={f.status === 403 ? 'info' : 'error'}
          role="alert"
          title={
            f.status === 403
              ? 'You cannot open this purchase order'
              : 'This purchase order did not load'
          }
          actions={f.status !== 403 ? <a href={here}>Try again</a> : null}
        >
          {f.status === 403
            ? 'Purchase orders are for procurement, accounts, finance and the warehouse. Ask an administrator if you need access.'
            : f.message}
        </Alert>
      </Page>
    );
  }

  const grants = poGrants(await getGrants(session));
  // The panels load on their own: one failing leaves the rest usable.
  const [versions, progress, activity, vendorResult] = await Promise.allSettled([
    listPoVersions(session, id),
    getPoProgress(session, id),
    getPurchaseOrderActivity(session, id),
    grants.vendorRead ? getVendor(session, po.vendorId) : Promise.resolve(null),
  ]);

  const approval = await loadApproval(session, approvalRequestOf(po, versions));
  const allowed = await getPermissionCheck(session);
  const can = orderActions(po.status, grants);
  // Only a draft changes vendor (F1-Q40 a), so only a draft the person may issue asks for the approved vendors.
  // The current vendor is left out: the API refuses a change to the same vendor.
  const vendorLookup = can.issue ? await loadVendors(session, 'approved') : undefined;
  const vendorChoices = (vendorLookup?.vendors ?? [])
    .filter((v) => v.id !== po.vendorId)
    .map((v) => ({ id: v.id, name: vendorName(v) }));
  const status = PO_STATUS_LABEL[po.status];
  const current =
    versions.status === 'fulfilled'
      ? versions.value.find((v) => v.version === po.currentVersion)
      : undefined;
  // The order decides both from the caller's live grants on it (F1-Q52): a read-only reader gets neither.
  // With the progress known, offered only while some line has room for a kind the person may receive.
  const receive = receiveAction(
    po.can?.receive === true,
    progress.status === 'fulfilled' ? progress.value : undefined,
    grants,
  );
  const mayEnterBill = po.can?.enterBill === true;
  const primary = primaryOrderAction({
    issue: can.issue,
    // Receive goods is promoted only for the warehouse grant: without it the receipt page may refuse the lines left.
    receive: receive !== null && grants.confirm,
    enterBill: mayEnterBill,
  });
  const received = (lineId: string): string | null =>
    progress.status === 'fulfilled'
      ? (progress.value.lines.find((l) => l.poLineId === lineId)?.receivedQuantity ?? null)
      : null;
  const pending = (lineId: string): string | null =>
    progress.status === 'fulfilled'
      ? (progress.value.lines.find((l) => l.poLineId === lineId)?.pendingQuantity ?? null)
      : null;

  const common = {
    purchaseOrderId: po.id,
    number: po.number,
    reloadHref: here,
  };

  const numberSystems = await numberSystemsRead;
  const facts: Fact[] = [
    {
      key: 'vendor',
      label: 'Vendor',
      value: grants.vendorRead ? (
        <Link href={`/vendors/${encodeURIComponent(po.vendorId)}`} className={styles.long}>
          {po.vendorName ?? 'Open the vendor'}
        </Link>
      ) : (
        <span className={styles.long}>{po.vendorName ?? 'Not recorded'}</span>
      ),
    },
    {
      key: 'total',
      label: current !== undefined ? `Total, version ${current.version}` : 'Approved total',
      value: (
        <span className={styles.numeric}>
          {poMoney(current?.total ?? po.approvedTotal, po.currency, numberSystems)}
        </span>
      ),
    },
    {
      key: 'totalNpr',
      label: 'Total in NPR',
      value: (
        <span className={styles.numeric}>
          {poMoney(current?.totalNpr ?? po.approvedTotalNpr, 'NPR', numberSystems)}
        </span>
      ),
    },
    { key: 'band', label: 'Approved band', value: bandText(po.approvedBand) },
    {
      key: 'terms',
      label: 'Payment terms',
      value: <span className={styles.numeric}>{po.paymentTermsDays} days</span>,
    },
    ...(po.remaining !== undefined && po.status !== 'draft'
      ? [
          {
            key: 'remaining',
            label: 'Remaining value',
            value: (
              <span className={styles.numeric}>
                {poMoney(po.remaining.remainingValue, po.remaining.currency, numberSystems)}
              </span>
            ),
          },
        ]
      : []),
    { key: 'currency', label: 'Currency', value: `${po.currency} (rate ${po.fxRate})` },
    {
      key: 'advance',
      label: 'Advance',
      value: <span className={styles.numeric}>{trimPercent(po.advancePercent)}%</span>,
    },
    {
      key: 'issued',
      label: 'Issued',
      value:
        po.issuedAt !== null ? (
          <time dateTime={po.issuedAt}>{when(po.issuedAt)}</time>
        ) : (
          <span className={styles.quiet}>Not yet</span>
        ),
    },
    ...(po.closedReason !== null
      ? [
          {
            key: 'closed',
            label: 'Reason it ended',
            value: <span className={styles.long}>{po.closedReason}</span>,
            wide: true,
          },
        ]
      : []),
  ];

  return (
    <Page className={layout.detail}>
      <div className={layout.detailHeader}>
        <Breadcrumb
          items={[{ label: 'Purchase orders', href: '/procurement/orders' }, { label: po.number }]}
        />
        <PageHeader
          title={<span className={styles.long}>{po.number}</span>}
          status={<Badge tone={status.tone}>{status.text}</Badge>}
          actions={
            <div className={styles.headActions}>
              {po.status !== 'draft' && !closedToReader(versions) ? (
                <LinkButton
                  href={`/procurement/receipts?po=${encodeURIComponent(po.id)}`}
                  variant="secondary"
                >
                  Receipts
                </LinkButton>
              ) : null}
              {can.amend ? (
                <AmendDialog
                  {...common}
                  idempotencyKey={randomUUID()}
                  currency={po.currency}
                  paymentTermsDays={po.paymentTermsDays}
                  termsText={po.termsText ?? null}
                  lines={po.lines.map((l) => ({
                    id: l.id,
                    lineNo: l.lineNo,
                    description: l.description,
                    uom: l.uom,
                    orderedQuantity: l.orderedQuantity,
                    unitPrice: l.unitPrice,
                    cancelledQuantity: l.cancelledQuantity,
                    received: received(l.id),
                    pending: pending(l.id),
                    kind: l.kind === 'service' ? 'service' : 'goods',
                    itemId: l.itemId ?? null,
                    itemCode: l.itemCode ?? null,
                  }))}
                />
              ) : null}
              {can.shortClose ? (
                <ReasonDialog kind="shortClose" {...common} idempotencyKey={randomUUID()} />
              ) : null}
              {can.cancel ? (
                <ReasonDialog kind="cancel" {...common} idempotencyKey={randomUUID()} />
              ) : null}
              {can.cancel ? <RecreateDialog {...common} idempotencyKey={randomUUID()} /> : null}
              {can.issue && !po.pendingVendorChange ? (
                <ChangeVendorDialog
                  {...common}
                  idempotencyKey={randomUUID()}
                  vendors={vendorChoices}
                  problem={vendorLookup?.problem}
                  search={vendorLookup?.more ?? false}
                  currentVendorId={po.vendorId}
                />
              ) : null}
              {mayEnterBill ? (
                <LinkButton
                  href={`/payables/bills/new?po=${encodeURIComponent(po.id)}`}
                  variant={primary === 'enterBill' ? 'primary' : 'secondary'}
                >
                  Enter bill
                </LinkButton>
              ) : null}
              {receive !== null ? (
                <LinkButton
                  href={`/procurement/receipts/new?po=${encodeURIComponent(po.id)}`}
                  variant={primary === 'receive' ? 'primary' : 'secondary'}
                >
                  {receive}
                </LinkButton>
              ) : null}
              {can.issue && !po.pendingVendorChange ? (
                <IssueDialog
                  {...common}
                  version={po.version}
                  termsText={po.termsText ?? null}
                  idempotencyKey={randomUUID()}
                />
              ) : null}
            </div>
          }
        />
      </div>

      {po.pendingVendorChange ? (
        <Alert tone="warning" role="status" title="A change of vendor is waiting for approval">
          This order stays with its current vendor, and cannot be issued, until the approvers
          decide.
        </Alert>
      ) : null}

      {po.status === 'amendment_pending' ? (
        <Alert tone="warning" role="status" title="An amendment is waiting for approval">
          This order stays as it was, and no action is open on it, until the approvers decide. New
          receipts are paused until then.
        </Alert>
      ) : null}
      {vendorResult.status === 'fulfilled' && vendorResult.value?.status === 'blocked' ? (
        <BlockedVendorBanner />
      ) : null}

      <div className={layout.detailColumns}>
        <Panel title="Order details">
          <FactList facts={facts.filter((fact) => !(fact.key === 'vendor'))} />
        </Panel>
        <Panel as="aside" title="Linked records" className={layout.linkedRecords}>
          <FactList facts={facts.filter((fact) => fact.key === 'vendor')} />
          {po.replacesPoId && po.replacesPoNumber ? (
            <p>
              <Link href={`/procurement/orders/${encodeURIComponent(po.replacesPoId)}`}>
                {`Replaces ${po.replacesPoNumber}`}
              </Link>
            </p>
          ) : null}
          {po.replacedByPoId && po.replacedByPoNumber ? (
            <p>
              <Link href={`/procurement/orders/${encodeURIComponent(po.replacedByPoId)}`}>
                {`Replaced by ${po.replacedByPoNumber}`}
              </Link>
            </p>
          ) : null}
          {can.cancel ? (
            <p className={styles.note}>
              Need a different vendor? {VENDOR_CHANGE_NOT_DRAFT}: use Cancel and recreate.
            </p>
          ) : null}
        </Panel>
      </div>
      <TermsPanel termsText={po.termsText ?? null} draft={po.status === 'draft'} />

      {approval ? <ApprovalHistory approval={approval} /> : null}

      <Lines numberSystems={numberSystems} po={po} progress={progress} />
      <DeliveryNoticesPanel purchaseOrderId={po.id} can={allowed} />
      <PoAcknowledgementPanel
        purchaseOrderId={po.id}
        can={allowed}
        answerable={ACKNOWLEDGEABLE_STATUSES.includes(po.status)}
      />
      {closedToReader(versions) ? null : (
        <Versions
          numberSystems={numberSystems}
          po={po}
          result={versions}
          here={here}
          mayRetryPdf={grants.issue}
        />
      )}
      {closedToReader(activity) ? null : (
        <RecordActivityPanel title="History" result={activity} what="history" retry={here} />
      )}
      <RecordComments subjectType="purchase_order" subjectId={po.id} />
    </Page>
  );
}
