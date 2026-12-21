import type { Metadata } from 'next';
import Link from 'next/link';

import { Alert } from '@/components/ui/alert';
import { EmptyState } from '@/components/ui/empty-state';
import { HubLayout } from '@/components/ui/hub-layout';
import { PageHeader } from '@/components/ui/page';
import { Panel } from '@/components/ui/panel';
import { Table, Td, Th } from '@/components/ui/table';
import { listVendors } from '@/lib/api-vendors';
import { listReorderAlerts, listReorderRules } from '@/lib/api-reorder';
import { listCostCenters, listDepartments } from '@/lib/api-procurement';
import { requireStaffSession } from '@/lib/bff';
import { getPermissionCheck } from '@/lib/live-permissions';
import { getGrants, hasGrant } from '@/lib/grants';
import { loadEnabledCurrencies } from '@/lib/enabled-currencies.server';
import { when } from '@/lib/kernel-format';

import { RaiseRequestDialog } from './_components/raise-request-dialog';
import { ReorderRuleDialog } from './_components/reorder-rule-dialog';
import { quantityText } from '@/components/supply/format';

export const metadata: Metadata = { title: 'Reorder · Business OS' };
export const dynamic = 'force-dynamic';

export default async function ReorderPage() {
  const session = await requireStaffSession('/inventory/reorder');
  const [grants, can] = await Promise.all([getGrants(session), getPermissionCheck(session)]);
  const mayManage = hasGrant(grants, 'inventory.reorder.manage');
  const mayRaise = hasGrant(grants, 'procurement.pr.create');

  if (!mayManage) {
    return (
      <HubLayout entryId="supply.stock" title="Stock" activeHref="/inventory/reorder" can={can}>
        <Alert tone="info" role="status">
          Your roles do not include reorder rules.
        </Alert>
      </HubLayout>
    );
  }

  const [alertsResult, vendors, departments, costCenters, currencies] = await Promise.all([
    Promise.all([
      listReorderAlerts(session, { limit: 100, offset: 0 }),
      listReorderRules(session, { limit: 100, offset: 0 }),
    ])
      .then(([alerts, rules]) => ({
        alerts: alerts.items,
        rules: rules.items,
        failed: false as const,
      }))
      .catch(() => ({ failed: true as const })),
    listVendors(session, { status: 'approved', limit: 100, offset: 0 })
      .then((result) => result.items.map(({ id, legalName }) => ({ id, legalName })))
      .catch(() => [] as { id: string; legalName: string }[]),
    mayRaise ? listDepartments(session).catch(() => []) : Promise.resolve([]),
    mayRaise
      ? listCostCenters(session)
          .then((centers) =>
            centers.map((center) => ({ ...center, status: center.active ? 'active' : 'inactive' })),
          )
          .catch(() => [])
      : Promise.resolve([]),
    mayRaise ? loadEnabledCurrencies(session) : Promise.resolve([]),
  ]);
  const data = alertsResult;

  return (
    <HubLayout
      entryId="supply.stock"
      title="Stock"
      activeHref="/inventory/reorder"
      can={can}
      actions={<ReorderRuleDialog mode="create" vendors={vendors} />}
    >
      <PageHeader title="Reorder" headingLevel={2} />
      {data.failed ? (
        <Alert
          tone="error"
          role="alert"
          title="The reorder list could not be loaded."
          actions={<Link href="/inventory/reorder">Try again</Link>}
        />
      ) : (
        <>
          <Panel title="Alerts">
            {data.alerts.length === 0 ? (
              <EmptyState title="Nothing is below its minimum" headingLevel={3} />
            ) : (
              <Table caption="Reorder alerts" minWidth={1020}>
                <thead>
                  <tr>
                    <Th>Item</Th>
                    <Th>Warehouse</Th>
                    <Th align="end">Available</Th>
                    <Th align="end">Minimum</Th>
                    <Th align="end">On order</Th>
                    <Th>Opened</Th>
                    <Th>Purchase request</Th>
                  </tr>
                </thead>
                <tbody>
                  {data.alerts.map((alert) => (
                    <tr key={alert.id}>
                      <Td>
                        <code>{alert.itemCode}</code> {alert.itemName}
                      </Td>
                      <Td>{alert.warehouseCode}</Td>
                      <Td align="end">
                        {quantityText(alert.available)} {alert.unitCode}
                      </Td>
                      <Td align="end">
                        {quantityText(alert.minQuantity)} {alert.unitCode}
                      </Td>
                      <Td align="end">
                        {quantityText(alert.onOrder)} {alert.unitCode}
                      </Td>
                      <Td nowrap>
                        <time dateTime={alert.openedAt}>{when(alert.openedAt, 'date')}</time>
                      </Td>
                      <Td>
                        {alert.purchaseRequestId ? (
                          <Link
                            href={`/procurement/requests/${encodeURIComponent(alert.purchaseRequestId)}`}
                          >
                            {alert.purchaseRequestNumber ?? 'Draft request'}
                          </Link>
                        ) : mayRaise ? (
                          <RaiseRequestDialog
                            alert={alert}
                            departments={departments}
                            costCenters={costCenters}
                            currencies={currencies}
                          />
                        ) : (
                          '-'
                        )}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Panel>
          <Panel title="Rules">
            {data.rules.length === 0 ? (
              <EmptyState title="No reorder rules yet" headingLevel={3} />
            ) : (
              <Table caption="Reorder rules" minWidth={960}>
                <thead>
                  <tr>
                    <Th>Item</Th>
                    <Th>Warehouse</Th>
                    <Th align="end">Minimum</Th>
                    <Th align="end">Reorder quantity</Th>
                    <Th>Preferred vendor</Th>
                    <Th>Active</Th>
                    <Th>
                      <span className="sr-only">Edit</span>
                    </Th>
                  </tr>
                </thead>
                <tbody>
                  {data.rules.map((rule) => (
                    <tr key={rule.id}>
                      <Td>
                        <code>{rule.itemCode}</code> {rule.itemName}
                      </Td>
                      <Td>{rule.warehouseCode}</Td>
                      <Td align="end">
                        {quantityText(rule.minQuantity)} {rule.unitCode}
                      </Td>
                      <Td align="end">
                        {quantityText(rule.reorderQuantity)} {rule.unitCode}
                      </Td>
                      <Td>{rule.preferredVendorName ?? '-'}</Td>
                      <Td>{rule.active ? 'Yes' : 'No'}</Td>
                      <Td>
                        <ReorderRuleDialog mode="edit" rule={rule} vendors={vendors} />
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Panel>
        </>
      )}
    </HubLayout>
  );
}
