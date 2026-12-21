import 'reflect-metadata';

import type { RoleKey } from '@bos/contracts';
import type { DbHandle } from '@bos/db';

import { ApprovalsCaller } from '../../src/modules/approvals/ports';
import { ApprovalsService } from '../../src/modules/approvals/requests.service';
import { PurchaseRequestSubject } from '../../src/modules/procurement/requests/purchase-request.subject';
import {
  InvoiceApprovalService,
  InvoiceApprovalSubject,
} from '../../src/modules/invoices/invoice-approval.service';
import { InvoiceDraftingService } from '../../src/modules/invoices/invoice-drafting.service';
import { InvoiceIssueService } from '../../src/modules/invoices/invoice-issue.service';
import { PartiesCaller } from '../../src/modules/parties/parties.caller';
import { PartyReadinessService } from '../../src/modules/parties/party-readiness.service';
import { InvoiceCaller } from '../../src/modules/invoices/invoice-support';
import { LedgerService } from '../../src/modules/ledger/ledger.service';
import { AuditService } from '../../src/platform/audit/audit.service';
import { AuthzService } from '../../src/platform/authz/authz.service';
import { type Principal } from '../../src/platform/authz/principal';
import { RoleCache } from '../../src/platform/authz/role-cache';
import type { Db } from '../../src/platform/db/db.module';
import { requestTx, withTx } from '../../src/platform/db/tx';
import { CurrencyEnabledService } from '../../src/platform/settings/currency-enabled';
import { MoneyService } from '../../src/platform/settings/money.service';
import { NumberingService } from '../../src/platform/settings/numbering.service';
import { SettingsService } from '../../src/platform/settings/settings.service';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../src/platform/tenancy/request-context';
import { SqlUsersStore } from '../../src/platform/users/users.store';
import { demoId, demoTx, type DemoActor, type DemoTarget, type Pool } from './target';

export const HISTORY_MONTHS = 6;

/** Item n of total, spread evenly over the HISTORY_MONTHS * 30 days before anchor, oldest first; never after anchor. */
export function historyDate(anchor: Date, n: number, total: number): Date {
  return new Date(
    anchor.getTime() -
      (HISTORY_MONTHS * 30 - Math.floor(((n + 1) * HISTORY_MONTHS * 30) / total)) * 86_400_000,
  );
}

export interface DemoServices {
  db: Db;
  authz: AuthzService;
  approvals: ApprovalsService;
  audit: AuditService;
  settings: SettingsService;
  money: MoneyService;
  numbering: NumberingService;
  drafting: InvoiceDraftingService;
  submitting: InvoiceApprovalService;
  issuing: InvoiceIssueService;
  as<T>(actor: DemoActor, key: string, fn: () => Promise<T>): Promise<T>;
  head(
    table: 'invoices',
    field: 'manual_reason',
    value: string,
  ): Promise<{ id: string; status: string; version: number } | undefined>;
  approve(documentId: string, actor: DemoActor, key: string): Promise<void>;
  now(): Date;
  setNow(date: Date): void;
}

export function demoServices(handle: DbHandle, target: DemoTarget): DemoServices {
  const db = handle.db as unknown as Db;
  const scope = { tenantId: target.tenantId, organizationId: target.organizationId };
  const audit = new AuditService(db);
  const cache = new RoleCache(db);
  const authz = new AuthzService(db, cache);
  const settings = new SettingsService(db);
  const money = new MoneyService(db, settings);
  const numbering = new NumberingService();
  const ledger = new LedgerService();
  const notify = { notifyUser: async () => {}, notifyRole: async () => {} };
  let now = target.anchor;
  const clock = () => now;
  const approvals = new ApprovalsService(
    db,
    audit,
    notify,
    new SqlUsersStore(db) as unknown as ConstructorParameters<typeof ApprovalsService>[3],
    new ApprovalsCaller(),
    clock,
  );
  approvals.registerSubject(new InvoiceApprovalSubject('tax_invoice', clock));
  approvals.registerSubject(new PurchaseRequestSubject(clock));
  const invoiceCaller = new InvoiceCaller();
  const drafting = new InvoiceDraftingService(
    db,
    authz,
    audit,
    invoiceCaller,
    ledger,
    new CurrencyEnabledService(settings),
    clock,
  );
  const submitting = new InvoiceApprovalService(
    db,
    authz,
    audit,
    invoiceCaller,
    approvals,
    notify,
    money,
    drafting,
    clock,
  );
  const issuing = new InvoiceIssueService(
    db,
    authz,
    audit,
    invoiceCaller,
    ledger,
    numbering,
    money,
    settings,
    new PartyReadinessService(db, authz, new PartiesCaller()),
    clock,
  );

  async function as<T>(actor: DemoActor, key: string, fn: () => Promise<T>): Promise<T> {
    const user = target.users[actor];
    const roles = user.roles as RoleKey[];
    const grants = await cache.grantsFor(scope.tenantId, scope.organizationId, roles);
    const principal: Principal = {
      ...scope,
      userId: user.userId,
      zitadelUserId: user.zitadelUserId,
      idpOrgId: user.idpOrgId,
      orgKind: 'staff',
      partyId: null,
      departmentId: user.departmentId,
      roles,
      status: 'active',
      grants,
    };
    return runWithRequestStore(`demo-${key}`, () => {
      bindIdentity({
        ...scope,
        userId: principal.zitadelUserId,
        idpOrgId: user.idpOrgId,
        orgKind: 'staff',
        partyId: null,
        departmentId: user.departmentId,
        roles,
        tokenExp: Math.floor(Date.now() / 1000) + 60,
      });
      bindPrincipal(principal);
      return fn();
    });
  }

  async function head(
    table: 'invoices',
    field: 'manual_reason',
    value: string,
  ): Promise<{ id: string; status: string; version: number } | undefined> {
    const result = await handle.pool.query<{ id: string; status: string; version: number }>(
      `SELECT id, status, version FROM app.${table} WHERE tenant_id = $1 AND organization_id = $2 AND ${field} = $3`,
      [scope.tenantId, scope.organizationId, value],
    );
    return result.rows[0];
  }

  async function approve(documentId: string, actor: DemoActor, key: string): Promise<void> {
    const result = await handle.pool.query<{
      id: string;
      version: number;
      current_seq: number;
      status: string;
    }>(
      `SELECT id, version, current_seq, status
       FROM app.approval_requests
       WHERE tenant_id = $1 AND organization_id = $2 AND document_id = $3
       ORDER BY submitted_at DESC LIMIT 1`,
      [scope.tenantId, scope.organizationId, documentId],
    );
    const request = result.rows[0];
    if (!request || request.status !== 'pending') return;
    await as(actor, key, () =>
      approvals.act(
        request.id,
        { action: 'approve', expectedVersion: request.version },
        demoId(scope.tenantId, key),
      ),
    );
  }

  return {
    db,
    authz,
    approvals,
    audit,
    settings,
    money,
    numbering,
    drafting,
    submitting,
    issuing,
    as,
    head,
    approve,
    now: () => now,
    setNow: (date: Date) => {
      now = date;
    },
  };
}

export async function seedDemoLeads(pool: Pool, target: DemoTarget): Promise<number> {
  return demoTx(pool, target, async (client) => {
    const result = await client.query(
      `INSERT INTO app.leads (id, tenant_id, organization_id, number, title, source, owner_user_id, created_by_user_id, company_name, contact_name, created_at, updated_at)
       SELECT md5($1::text || ':demo-lead:' || n)::uuid, $1::uuid, $2, 'DEMO-LD-' || lpad(n::text, 3, '0'), 'Website enquiry ' || n, 'website', $3, $3,
         (ARRAY['Brew Haha Cafe','Byte Size Labs','Tread Lightly Shoes','Pane in the Glass','Sew What Tailors','Wok This Way'])[1 + (n - 1) % 6],
         (ARRAY['Sal Esman','Bea Uyer','Penny Wise','Rob Otics','Terry Tory','Cliff Hanger'])[1 + (n - 1) % 6],
         $4::timestamptz - ((180 - (n * 3))::text || ' days')::interval,
         $4::timestamptz - ((180 - (n * 3))::text || ' days')::interval
       FROM generate_series(1, 60) n ON CONFLICT DO NOTHING`,
      [target.tenantId, target.organizationId, target.users.sales.userId, target.anchor],
    );
    return result.rowCount ?? 0;
  });
}

export async function seedDemoInvoices(handle: DbHandle, target: DemoTarget): Promise<number> {
  const services = demoServices(handle, target);
  const scope = { tenantId: target.tenantId, organizationId: target.organizationId };
  await services.as('founder', 'settings', async () => {
    const { actor } = requestTx();
    for (const [key, value] of [
      ['entity.pan_vat_no', '123456789'],
      ['entity.address', { line: '12 Durbar Marg', city: 'Kathmandu', country: 'NP' }],
    ] as const) {
      if ((await services.settings.get(scope, key)) === null) {
        await withTx(services.db, scope, actor, (tx) => services.settings.set(tx, key, value));
      }
    }
  });

  let issuedCount = 0;
  for (let n = 0; n < 24; n += 1) {
    services.setNow(historyDate(target.anchor, n, 24));
    const key = 'demo-invoice-' + n;
    const reason = 'Demo history sale ' + (n + 1);
    let h = await services.head('invoices', 'manual_reason', reason);
    if (!h) {
      const { invoice } = await services.as('finance2', key, () =>
        services.drafting.draftManual(
          {
            customerId: target.customers.dev,
            currency: 'NPR',
            manualReason: reason,
            supplyType: 'service',
            lines: [
              {
                description: 'Support and maintenance (demo)',
                uom: 'lot',
                quantity: '1',
                unitPrice: ['45000.00', '82000.00', '120000.00', '36500.00'][n % 4]!,
                taxCodeId: target.vatTaxCodeId,
              },
            ],
          },
          demoId(target.tenantId, key),
        ),
      );
      h = { id: invoice.id, status: invoice.status, version: invoice.version };
    }
    if (h.status === 'draft') {
      const invoiceId = h.id;
      const version = h.version;
      await services.as('finance2', `${key}-submit`, () =>
        services.submitting.submit(
          invoiceId,
          { expectedVersion: version },
          demoId(target.tenantId, `${key}-submit`),
        ),
      );
    }
    if (h.status !== 'issued') {
      const result = await handle.pool.query<{ current_seq: number; status: string }>(
        `SELECT current_seq, status FROM app.approval_requests
         WHERE tenant_id = $1 AND organization_id = $2 AND document_id = $3
         ORDER BY submitted_at DESC LIMIT 1`,
        [target.tenantId, target.organizationId, h.id],
      );
      const request = result.rows[0];
      if (request?.status === 'pending' && request.current_seq === 1) {
        await services.approve(h.id, 'accountant', `${key}-check`);
      }
      const refreshed = await services.head('invoices', 'manual_reason', reason);
      if (refreshed?.status === 'submitted') {
        await services.approve(h.id, 'finance', `${key}-approve`);
      }
      const finalRow = await services.head('invoices', 'manual_reason', reason);
      if (finalRow?.status === 'approved') {
        await services.as('finance', `${key}-issue`, () =>
          services.issuing.issue(
            finalRow.id,
            { expectedVersion: finalRow.version },
            demoId(target.tenantId, `${key}-issue`),
          ),
        );
        issuedCount += 1;
      }
    }
  }
  services.setNow(target.anchor);
  return issuedCount;
}
