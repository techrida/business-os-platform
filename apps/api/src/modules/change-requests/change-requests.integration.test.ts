import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import {
  PortalChangeRequestSchema,
  type ChangeRequestDto,
  type ChangeRequestAssessment,
} from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { beforeAll, afterAll, it, expect, vi } from 'vitest';
import { eventsVisibleTo } from '../../platform/audit/cost-redaction';
import { ChangeRequestsController } from './change-requests.controller';
import { dbBusyKindOf } from '../../platform/db/busy';
import { DocumentsService } from '../../platform/documents/documents.service';
import type { NotifyService } from '../../platform/notify/notify.service';
import { SettingsService } from '../../platform/settings/settings.service';
import {
  CHANGE_REQUEST_WORKFLOW_SPEC,
  PROJECT_BUDGET_WORKFLOW_SPEC,
} from '../access-settings/access-catalogue';
import { ACT_TX_TRIES } from '../approvals/requests.service';
import { LedgerService } from '../ledger/ledger.service';
import { ProjectBudgetSubject } from '../projects/project-budget.subject';
import { createProjectsFixture, type ProjectsFixture } from '../projects/test/projects.fixture';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { ChangeRequestsModule } from './change-requests.module';
import { ChangeRequestsService } from './change-requests.service';
import { ChangeRequestDocumentOwnerPolicy, crOwnerLoader } from './change-request-document.policy';
import { ChangeRequestApprovalSubject } from './change-request.subject';

let db: TestDatabase, owner: Pool, app: Pool, f: ProjectsFixture, svc: ChangeRequestsService;
let module: ChangeRequestsModule, docs: DocumentsService;
let taxId: string;
beforeAll(async () => {
  db = await createTestDatabase();
  owner = new Pool({ connectionString: db.ownerUrl, max: 2 });
  app = new Pool({ connectionString: db.appNoRlsUrl, max: 5 });
  f = await createProjectsFixture({ db: drizzle({ client: app }), ownerPool: owner });
  for (const spec of [CHANGE_REQUEST_WORKFLOW_SPEC, PROJECT_BUDGET_WORKFLOW_SPEC])
    await f.publishWorkflow(spec.documentType, spec.documentType, spec);
  f.approverRoles.management!.push(f.users.otherPm);
  f.approvals.registerSubject(new ProjectBudgetSubject(f.lifecycle, f.audit));
  const notify = f.notify as unknown as NotifyService;
  const sales = new SalesOrdersService(
    f.db,
    new SettingsService(f.db),
    f.numbering,
    f.audit,
    new LedgerService(),
    f.caller,
  );
  svc = new ChangeRequestsService(
    f.db,
    f.audit,
    f.caller,
    f.numbering,
    f.approvals,
    notify,
    f.lifecycle,
    sales,
  );
  const nest = await Test.createTestingModule({ providers: [DocumentsService] })
    .useMocker(() => ({}))
    .compile();
  docs = nest.get(DocumentsService);
  module = new ChangeRequestsModule(f.db, docs, f.approvals, f.audit, notify);
  const ownerRegistration = vi.spyOn(docs, 'registerOwner');
  const subjectRegistration = vi.spyOn(f.approvals, 'registerSubject');
  module.onModuleInit();
  expect(ownerRegistration.mock.calls.map(([p]) => p.ownerType)).toEqual(['change_request']);
  expect(subjectRegistration.mock.calls.map(([p]) => p.documentType)).toEqual(['change_request']);
  ownerRegistration.mockRestore();
  subjectRegistration.mockRestore();
  taxId = randomUUID();
  await f.systemTx((tx) =>
    tx.execute(sql`insert into app.tax_codes (id,tenant_id,code,name,kind,rate_bp,creditable,effective_from)
 values (${taxId},${f.scope.tenantId},'CRVAT','VAT 13%','vat',1300,true,'2020-01-01')`),
  );
});
afterAll(async () => {
  try {
    await Promise.all([owner?.end(), app?.end()]);
  } finally {
    await db?.drop();
  }
});

function hidden(dto: unknown) {
  expect(dto).not.toHaveProperty('internalCostImpactNpr');
  expect(dto).not.toHaveProperty('marginImpactPct');
}
async function create(projectId?: string) {
  f.as('pm');
  const project = projectId ?? (await f.seedProject('draft')).projectId;
  const row = await svc.create(
    {
      projectId: project,
      title: 'Scope revision',
      description: 'Update delivery scope',
      reason: 'Customer request',
      documentIds: [],
    },
    randomUUID(),
  );
  hidden(row);
  return row;
}
async function assess(
  cr: ChangeRequestDto,
  amount: string,
  overrides: Partial<ChangeRequestAssessment> = {},
) {
  return svc.assess(cr.id, {
    expectedVersion: cr.version,
    scopeImpact: 'Revise scope',
    effortHours: '4',
    timelineImpactDays: 2,
    budgetImpact: 'Additional labour',
    pricing: 'priced',
    currency: 'NPR',
    amount,
    nprEquivalent: amount,
    ...overrides,
  });
}
function submit(cr: ChangeRequestDto, signedAddendumDocumentId?: string) {
  return svc.submit(cr.id, { expectedVersion: cr.version, signedAddendumDocumentId }, randomUUID());
}
async function file(id: string, ownerType = 'change_request') {
  const documentId = randomUUID(),
    { tenantId, organizationId } = f.scope;
  await f.systemTx(async (tx) => {
    await tx.execute(sql`insert into app.documents(id,tenant_id,organization_id,owner_type,owner_id)
 values (${documentId},${tenantId},${organizationId},${ownerType},${id})`);
    await tx.execute(sql`insert into app.document_versions(tenant_id,organization_id,document_id,version,filename,declared_mime,size_bytes,storage_key,status)
 values (${tenantId},${organizationId},${documentId},1,'addendum.pdf','application/pdf',128,${randomUUID()},'clean')`);
  });
  return documentId;
}
function act(cr: ChangeRequestDto, action: 'approve' | 'return' | 'reject') {
  return f.approvals.act(
    cr.approvalRequestId!,
    { action, expectedVersion: 1, comment: 'Commercial review' },
    randomUUID(),
  );
}
it('retains the revised quotation on reassessment until explicitly cleared', async () => {
  const project = await f.seedProject('draft');
  const { quotationId } = await f.seedConfirmedSalesOrder(project.customerPartyId);
  const cr = await create(project.projectId);
  const linked = await assess(cr, '100.00', { revisedQuotationId: quotationId });
  expect((await svc.get(cr.id)).revisedQuotationId).toBe(quotationId);
  const retained = await assess(linked, '120.00');
  expect((await svc.get(cr.id)).revisedQuotationId).toBe(quotationId);
  await assess(retained, '120.00', { revisedQuotationId: null });
  expect((await svc.get(cr.id)).revisedQuotationId).toBeNull();
});
it.each([
  { internalCostImpactNpr: '50.00' },
  { internalCostImpactNpr: null },
  { marginImpactPct: '1.5' },
  { marginImpactPct: null },
])('denies a PM without cost access when the assessment includes %j', async (fields) => {
  const cr = await create();
  await expect(assess(cr, '100.00', fields)).rejects.toMatchObject({
    status: 403,
    response: { code: 'forbidden' },
  });
});
it('lets a cost reader clear the cost and margin explicitly', async () => {
  const cr = await create();
  f.as('pmo');
  const set = await assess(cr, '100.00', {
    internalCostImpactNpr: '50.00',
    marginImpactPct: '1.5',
  });
  expect(set).toMatchObject({ internalCostImpactNpr: '50.00', marginImpactPct: '50.0000' });
  await assess(set, '100.00', { internalCostImpactNpr: null, marginImpactPct: null });
  expect(await svc.get(cr.id)).toMatchObject({
    internalCostImpactNpr: null,
    marginImpactPct: null,
  });
});
it('ignores a typed margin and recomputes it when the price changes', async () => {
  const cr = await create();
  f.as('pmo');
  const assessed = await assess(cr, '100.00', {
    internalCostImpactNpr: '50.00',
    marginImpactPct: '1.5',
  });
  expect(assessed.marginImpactPct).toBe('50.0000');

  f.as('pm');
  const repriced = await assess(assessed, '200.00');
  expect(repriced).not.toHaveProperty('marginImpactPct');

  f.as('pmo');
  expect((await svc.get(cr.id)).marginImpactPct).toBe('75.0000');
  f.as('pm');
  expect(await svc.get(cr.id)).not.toHaveProperty('marginImpactPct');
});
it('holds the attachment decision stable until the document transaction commits', async () => {
  const cr = await create();
  const policy = new ChangeRequestDocumentOwnerPolicy(crOwnerLoader(f.db), () =>
    Promise.resolve(false),
  );
  const lockSql = 'select id from app.project_change_requests where id=$1 for no key update nowait';
  await f.systemTx(async (tx) => {
    expect(await policy.canAttach(f.scope, cr.id, tx)).toBe(true);
    await expect(owner.query(lockSql, [cr.id])).rejects.toMatchObject({ code: '55P03' });
  });
  expect((await owner.query(lockSql, [cr.id])).rowCount).toBe(1);
});
it('serializes submission and a document mutation while the evidence version is locked', async () => {
  const cr = await assess(await create(), '150000.00');
  const signed = await file(cr.id);
  const policy = new ChangeRequestDocumentOwnerPolicy(crOwnerLoader(f.db), () =>
    Promise.resolve(false),
  );
  let submitting: Promise<ChangeRequestDto> | undefined;
  try {
    await f.projectTx(async (tx) => {
      // Keep the version locked across the savepoint. The FK on the signed addendum
      // needs a key-share lock on the document itself when submission first sets it.
      await tx.execute(
        sql`select id from app.document_versions where document_id=${signed} for update`,
      );
      await tx.execute(sql`savepoint attachment_check`);
      await tx.execute(sql`select id from app.documents where id=${signed} for update`);
      expect(await policy.canAttach(f.scope, cr.id, tx, signed)).toBe(true);
      submitting = submit(cr, signed);
      void submitting.catch(() => undefined);
      await vi.waitFor(
        async () => {
          const waiting = await tx.execute<{ blocked: boolean }>(sql`
          select exists(select from pg_locks where not granted
            and pg_backend_pid() = any(pg_blocking_pids(pid))) as blocked`);
          expect(waiting.rows[0]?.blocked).toBe(true);
        },
        { timeout: 2000 },
      );
      await tx.execute(sql`rollback to savepoint attachment_check`);
      // Submission must finish while this transaction still locks the evidence version.
      await vi.waitFor(
        async () => {
          const state = await tx.execute<{ status: string }>(
            sql`select status from app.project_change_requests where id=${cr.id}`,
          );
          expect(state.rows[0]?.status).toBe('pending_internal_approval');
        },
        { timeout: 2000 },
      );
      expect(await policy.canAttach(f.scope, cr.id, tx, signed)).toBe(false);
    });
  } finally {
    await submitting;
  }
});

it('removes both spellings of cost and margin from the visible audit trail', async () => {
  const created = await create();
  f.as('pmo');
  const cr = await assess(created, '100.00', {
    internalCostImpactNpr: '50.00',
    marginImpactPct: '1.5',
  });
  f.as('pm');
  const events = await f.audit.list(f.scope, { entityId: cr.id, limit: 100 });
  expect(events.some((e) => e.action === 'change_request.assessed')).toBe(true);
  expect(events.some((e) => JSON.stringify(e.after).includes('internal_cost_impact_npr'))).toBe(
    true,
  );
  const visible = eventsVisibleTo(f.caller.current().principal, events);
  expect(JSON.stringify(visible)).not.toMatch(
    /internalCostImpactNpr|marginImpactPct|internal_cost_impact_npr|margin_impact_pct/,
  );
  expect(events.every((e) => e.entityType === 'project_change_requests')).toBe(true);
});

it('binds portal submission to the customer party and returns the portal contract', async () => {
  const project = await f.seedProject('draft');
  const raise = (customerPartyId: string) =>
    f.projectTx((tx, actor) =>
      svc.submitChangeRequest(tx, f.scope, actor, {
        origin: 'portal',
        projectId: project.projectId,
        customerPartyId,
        requestedByUserId: f.users.otherPm,
        title: 'Portal request',
        description: 'Extend delivery',
        reason: 'Customer request',
      }),
    );
  await expect(raise(await f.seedCustomer())).rejects.toMatchObject({ status: 404 });
  const submitted = await raise(project.customerPartyId.toUpperCase());
  expect(PortalChangeRequestSchema.parse(submitted)).toMatchObject({
    status: 'submitted',
    title: 'Portal request',
    priced: false,
    currency: null,
    amount: null,
  });
});
it('requires assessment before routing', async () => {
  const cr = await create();
  await expect(submit(cr)).rejects.toMatchObject({
    status: 409,
    response: { code: 'assessment_required' },
  });
});
it.each([
  { amount: '100000.00', roles: ['finance'] },
  { amount: '-100000.00', roles: ['finance'] },
  { amount: '150000.00', roles: ['finance', 'management'] },
  { amount: '-150000.00', roles: ['finance', 'management'] },
  { amount: '1000000.01', roles: ['finance', 'management', 'founder'] },
  { amount: '1000000.01', founder: true, roles: ['finance', 'management', 'management'] },
])('routes $amount to $roles', async ({ amount, roles, ...options }) => {
  const cr = await assess(await create(), amount);
  if ('founder' in options && options.founder) {
    f.as('founder');
  }
  let signed: string | undefined;
  if (roles.length > 1) {
    await expect(submit(cr)).rejects.toMatchObject({
      status: 422,
      response: { code: 'signed_addendum_required' },
    });
    await expect(
      submit(cr, await file(cr.projectId, 'project_shared_document')),
    ).rejects.toMatchObject({ status: 422, response: { code: 'invalid_document' } });
    signed = await file(cr.id);
  }
  const routed = await submit(cr, signed);
  f.as('finance');
  const approval = await f.approvals.get(routed.approvalRequestId!);
  expect(approval.steps.map((step) => step.roleKey)).toEqual(roles);
});
it('enforces separation of duties and filters cost in CR and approval reads', async () => {
  const created = await create();
  f.as('pmo');
  const cr = await assess(created, '10.00', {
    internalCostImpactNpr: '50.00',
    marginImpactPct: '1.5',
  });
  f.as('pm');
  f.approverRoles.finance!.push(f.users.pm);
  try {
    const routed = await submit(cr);
    hidden(routed);
    hidden(await svc.get(cr.id));
    hidden((await svc.list(cr.projectId)).items[0]);
    hidden((await f.approvals.get(routed.approvalRequestId!)).snapshot);
    await expect(act(routed, 'approve')).rejects.toMatchObject({ status: 404 });
    f.as('finance');
    for (const dto of [
      await svc.get(cr.id),
      (await svc.list(cr.projectId)).items[0],
      (await f.approvals.get(routed.approvalRequestId!)).snapshot,
    ]) {
      expect(dto).toMatchObject({ internalCostImpactNpr: '50.00', marginImpactPct: '-400.0000' });
    }
  } finally {
    f.approverRoles.finance!.pop();
  }
});
it('returns for reassessment and rejects a resubmission', async () => {
  const cr = await submit(await assess(await create(), '10.00'));
  f.as('finance');
  await act(cr, 'return');
  f.as('pm');
  const returned = await svc.get(cr.id);
  expect(returned.status).toBe('assessing');
  const again = await submit(await assess(returned, '20.00'));
  expect(again.approvalRequestId).not.toBe(cr.approvalRequestId);
  f.as('finance');
  await act(again, 'reject');
  expect((await svc.get(cr.id)).status).toBe('rejected');
});
it('redacts cost when withdrawing', async () => {
  const cr = await assess(await create(), '10.00');
  hidden(await svc.withdraw(cr.id, { expectedVersion: cr.version, reason: 'Cancelled' }));
});
it('rolls the approval and CR back together after deadlock retries are exhausted in onDecided', async () => {
  const cr = await submit(await assess(await create(), '10.00'));
  f.as('finance');
  const original = ChangeRequestApprovalSubject.prototype.onDecided;
  const hook = vi
    .spyOn(ChangeRequestApprovalSubject.prototype, 'onDecided')
    .mockImplementation(async function (this: ChangeRequestApprovalSubject, tx, id, outcome) {
      await original.call(this, tx, id, outcome);
      await tx.execute(
        sql`DO $$ BEGIN RAISE EXCEPTION 'injected deadlock' USING ERRCODE='40P01'; END $$`,
      );
    });
  try {
    const error = await act(cr, 'approve').catch((e: unknown) => e);
    expect(dbBusyKindOf(error)).toBe('deadlock');
    expect(hook).toHaveBeenCalledTimes(ACT_TX_TRIES);
    expect((await svc.get(cr.id)).status).toBe('pending_internal_approval');
    expect((await f.approvals.get(cr.approvalRequestId!)).status).toBe('pending');
  } finally {
    hook.mockRestore();
  }
});
it('rejects duplicate registrations for both module ports', () => {
  expect(() => module.onModuleInit()).toThrow(/owner type "change_request" is already registered/);
  expect(() =>
    f.approvals.registerSubject(
      new ChangeRequestApprovalSubject(f.audit, f.notify as unknown as NotifyService),
    ),
  ).toThrow(/subject "change_request" is already registered/);
});
it.each([
  { amount: '100.00', mode: 'appended', total: '1243.00', margin: '50.0000' },
  { amount: '-100.00', mode: 'reduced_planned_lines', total: '1017.00', margin: '50.0000' },
  { amount: '-100.00', mode: 'credit_note_required', total: '1130.00', margin: '50.0000' },
  {
    amount: '-600.00',
    mode: 'credit_note_required',
    total: '1130.00',
    margin: '91.6667',
    billed: true,
  },
])(
  'preserves assessed cost through a PM timeline edit and applies the budget and order ($mode, $amount)',
  async ({ amount, mode, total, margin, ...seed }) => {
    const order = await f.seedConfirmedSalesOrder();
    const { projectId } = await f.seedProject('active', order);
    await f.projectTx(async (tx) => {
      await tx.execute(sql`update app.projects set planned_end='2026-12-10' where id=${projectId}`);
      await tx.execute(sql`insert into app.sales_order_tax_summary(tenant_id,organization_id,sales_order_id,tax_code_id,label,rate,base,tax)
 values (${f.scope.tenantId},${f.scope.organizationId},${order.salesOrderId},${taxId},'VAT 13%',13,1000,130)`);
    });
    if ('billed' in seed) {
      // The first 565.00 was invoiced. Only the other 565.00 can absorb the VAT-inclusive 678.00 cut.
      await f.systemTx(async (tx) => {
        const {
          rows: [line],
        } = await tx.execute<{ id: string }>(
          sql`select id from app.billing_schedule_lines where sales_order_id=${order.salesOrderId} and seq=1`,
        );
        const id = randomUUID();
        await tx.execute(sql`insert into app.invoices(id,tenant_id,organization_id,kind,customer_party_id,sales_order_id,schedule_line_id,currency,subtotal,taxable_vat_amount,tax_amount,total)
      values (${id},${f.scope.tenantId},${f.scope.organizationId},'tax_invoice',${order.customerPartyId},${order.salesOrderId},${line!.id},'NPR',500,500,65,565)`);
        await tx.execute(
          sql`update app.invoices set status='approved',version=version+1 where id=${id}`,
        );
        await tx.execute(sql`update app.invoices set status='issued',number='INV-CR-1',seq=1,fiscal_year='2083/84',
      issue_date='2026-11-20',issue_date_bs='2083-08-05',due_date='2026-12-20',fx_rate=1,amount_npr=total,
      seller_snapshot='{}',buyer_snapshot='{}',content_hash=sha256('invoice'::bytea),issued_at=now(),version=version+1 where id=${id}`);
        await tx.execute(
          sql`update app.billing_schedule_lines set status='invoiced',invoice_id=${id},version=version+1 where id=${line!.id}`,
        );
      });
    }
    const before = await f.readProject(projectId);
    const created = await create(projectId);
    f.as('pmo');
    const cost = mode === 'appended' ? '50.00' : '-50.00';
    const assessed = await assess(created, amount, {
      internalCostImpactNpr: cost,
      marginImpactPct: '1.5',
      timelineImpactDays: 1,
    });
    f.as('pm');
    const cr = await assess(assessed, amount, { timelineImpactDays: 2 });
    hidden(cr);
    const signed = await file(cr.id);
    const routed = await submit(cr, signed);
    f.as('finance');
    await act(routed, 'approve');
    const pending = await svc.get(cr.id);
    expect(pending).toMatchObject({ internalCostImpactNpr: cost, marginImpactPct: margin });
    const decide = (customerPartyId: string) =>
      f.projectTx((tx, actor) =>
        svc.recordCustomerCrDecision(tx, f.scope, actor, {
          customerPartyId,
          changeRequestId: cr.id,
          expectedVersion: pending.version,
          actorUserId: f.users.otherPm,
          decision: 'approve',
        }),
      );
    await expect(decide(await f.seedCustomer())).rejects.toMatchObject({ status: 404 });
    const approved = await decide(order.customerPartyId.toUpperCase());
    expect(PortalChangeRequestSchema.parse(approved)).toMatchObject({
      id: cr.id,
      status: 'approved',
      priced: true,
      currency: 'NPR',
      amount,
      timelineImpactDays: 2,
    });
    const policy = new ChangeRequestDocumentOwnerPolicy(crOwnerLoader(f.db), () =>
      Promise.resolve(false),
    );
    expect(await policy.canAttach(f.scope, cr.id, undefined, signed)).toBe(false);
    f.asUser(f.users.finance, 'accountant');
    const controller = new ChangeRequestsController(svc);
    const { version } = await svc.get(cr.id);
    if (mode === 'appended') {
      const secondTax = randomUUID();
      await f.systemTx(async (tx) => {
        await tx.execute(sql`insert into app.tax_codes (id,tenant_id,code,name,kind,rate_bp,creditable,effective_from)
          values (${secondTax},${f.scope.tenantId},'CRZERO','Zero','zero',0,false,'2020-01-01')`);
        await tx.execute(sql`insert into app.sales_order_tax_summary(tenant_id,organization_id,sales_order_id,tax_code_id,label,rate,base,tax)
          values (${f.scope.tenantId},${f.scope.organizationId},${order.salesOrderId},${secondTax},'Zero',0,0,0)`);
      });
      await expect(controller.apply(cr.id, { expectedVersion: version })).rejects.toMatchObject({
        status: 422,
        response: { code: 'tax_code_required' },
      });
    }
    const applied = await controller.apply(cr.id, {
      ...(mode === 'appended' ? { taxCodeId: taxId.toUpperCase() } : {}),
      expectedVersion: version,
      descopeMode:
        'billed' in seed
          ? 'reduce_planned_lines'
          : mode === 'credit_note_required'
            ? 'credit_note'
            : undefined,
    });
    hidden(applied);
    expect(applied.status).toBe('applied');
    expect(await f.readProject(projectId)).toMatchObject({
      planVersion: before.planVersion + 1,
      plannedEnd: '2026-12-12',
    });
    const result = await owner.query<{ total: string }>(
      'select total from app.sales_orders where id=$1',
      [order.salesOrderId],
    );
    expect(result.rows[0]?.total).toBe(total);
    const schedule = await owner.query<{ seq: number; amount: string }>(
      'select seq,amount from app.billing_schedule_lines where sales_order_id=$1 order by seq',
      [order.salesOrderId],
    );
    expect(
      (
        await owner.query(
          "select status,total_npr_equiv,approval_request_id from app.project_budgets where project_id=$1 and kind='revision'",
          [projectId],
        )
      ).rows,
    ).toEqual([
      {
        status: 'pending_approval',
        total_npr_equiv: mode === 'appended' ? '1050.00' : '950.00',
        approval_request_id: expect.any(String) as string,
      },
    ]);
    if (mode === 'appended') {
      expect(schedule.rows[2]).toMatchObject({ seq: 3, amount: '113.00' });
      expect(
        (
          await owner.query(
            'select unit_price from app.sales_order_lines where sales_order_id=$1',
            [order.salesOrderId],
          )
        ).rows,
      ).toEqual([{ unit_price: '100.00' }]);
    } else {
      expect(schedule.rows.map((row) => row.amount)).toEqual(
        mode === 'credit_note_required' ? ['565.00', '565.00'] : ['565.00', '452.00'],
      );
      expect(
        (
          await owner.query<{ descope_mode: string }>(
            'select descope_mode from app.project_change_requests where id=$1',
            [cr.id],
          )
        ).rows[0]?.descope_mode,
      ).toBe(mode === 'credit_note_required' ? 'credit_note' : 'reduce_planned_lines');
    }
  },
);
