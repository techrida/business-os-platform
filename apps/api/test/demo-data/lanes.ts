import 'reflect-metadata';

import type { CreatePurchaseRequestBody } from '@bos/contracts';

import type { DbHandle } from '@bos/db';

import { PmCaller } from '../../src/modules/pm/pm.caller';
import { PmMilestonesService } from '../../src/modules/pm/milestones/pm-milestones.service';
import { PurchaseRequestsCaller } from '../../src/modules/procurement/requests/purchase-requests.caller';
import { PurchaseRequestsService } from '../../src/modules/procurement/requests/purchase-requests.service';
import { CurrencyEnabledService } from '../../src/platform/settings/currency-enabled';
import { demoServices, historyDate } from './history';
import { DemoDataError, demoId, type DemoTarget } from './target';

export async function seedDemoPurchaseRequests(
  handle: DbHandle,
  target: DemoTarget,
): Promise<number> {
  const services = demoServices(handle, target);
  const costCenters = await handle.pool.query<{ id: string }>(
    `SELECT id FROM app.cost_centers WHERE tenant_id = $1 AND organization_id = $2 ORDER BY code LIMIT 1`,
    [target.tenantId, target.organizationId],
  );
  const costCenterId = costCenters.rows[0]?.id;
  if (!costCenterId) throw new DemoDataError('No cost center in the demo company');
  const departmentId = target.users.finance2.departmentId;
  if (!departmentId) throw new DemoDataError('No department for finance2');
  const notify = { notifyUser: async () => {}, notifyRole: async () => {} };
  const requests = new PurchaseRequestsService(
    services.db,
    services.authz,
    services.approvals,
    notify,
    services.audit,
    services.numbering,
    services.money,
    new PurchaseRequestsCaller(),
    services.now,
    new CurrencyEnabledService(services.settings),
  );
  let created = 0;
  for (let n = 0; n < 12; n += 1) {
    services.setNow(historyDate(target.anchor, n, 12));
    const key = 'demo-pr-' + n;
    const justification = 'Demo history purchase ' + (n + 1);
    const existing = await handle.pool.query(
      'SELECT 1 FROM app.purchase_requests WHERE tenant_id = $1 AND organization_id = $2 AND justification = $3',
      [target.tenantId, target.organizationId, justification],
    );
    if ((existing.rowCount ?? 0) > 0) continue;
    const body: CreatePurchaseRequestBody = {
      requestType: 'goods',
      departmentId,
      costCenterId,
      justification,
      requiredBy: new Date(services.now().getTime() + 14 * 86_400_000).toISOString().slice(0, 10),
      budgetCode: 'DEMO',
      currency: 'NPR',
      isEmergency: false,
      lines: [
        {
          description: 'Demo history purchase line',
          uom: 'pcs',
          quantity: '1',
          estimatedUnitPrice: '1000.00',
        },
      ],
    };
    const createdRow = await services.as('finance2', key, () =>
      requests.create(body, demoId(target.tenantId, key)),
    );
    await services.as('finance2', `${key}-submit`, () =>
      requests.submit(createdRow.id, undefined, `${key}-submit`),
    );
    created += 1;
  }
  return created;
}

export async function seedDemoMilestones(handle: DbHandle, target: DemoTarget): Promise<number> {
  const services = demoServices(handle, target);
  const project = await handle.pool.query<{ id: string }>(
    `SELECT id FROM app.projects
     WHERE tenant_id = $1 AND organization_id = $2 AND customer_party_id = $3
     ORDER BY created_at DESC LIMIT 1`,
    [target.tenantId, target.organizationId, target.customers.dev],
  );
  const projectId = project.rows[0]?.id;
  if (!projectId) {
    console.log('demo data: milestones: 0 rows written (no project of CUST-DEV)');
    return 0;
  }
  const milestones = new PmMilestonesService(services.db, new PmCaller());
  let created = 0;
  for (let n = 0; n < 6; n += 1) {
    const title = 'Demo milestone ' + (n + 1);
    const existing = await handle.pool.query(
      'SELECT 1 FROM app.project_milestones WHERE tenant_id = $1 AND organization_id = $2 AND project_id = $3 AND title = $4',
      [target.tenantId, target.organizationId, projectId, title],
    );
    if ((existing.rowCount ?? 0) > 0) continue;
    const dueDate = new Date(
      Date.UTC(
        target.anchor.getUTCFullYear(),
        target.anchor.getUTCMonth() - (5 - n),
        Math.min(target.anchor.getUTCDate(), 28),
      ),
    )
      .toISOString()
      .slice(0, 10);
    await services.as('founder', 'demo-milestone-' + n, () =>
      milestones.create(projectId, {
        title,
        dueDate,
        customerVisible: true,
        requiresCustomerSignOff: true,
        deliverables: [],
      }),
    );
    created += 1;
  }
  return created;
}
