// HandoversService against a migrated database (P5-U3 DESIGN H1-H9, X3, X4): the real service, AuditService,
// NumberingService, ProjectsLifecycleService and the 0224/0226 constraints. Faked: the request context (caller) and
// notify (spies). Setup: test/projects.fixture.ts.
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_PM_STATES,
  DecideHandoverBodySchema,
  HANDOVER_CHECKLIST_ITEMS,
  type HandoverChecklistEntry,
  type HandoverDto,
} from '@bos/contracts';
import { createStaffUser } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { NotifyService } from '../../platform/notify/notify.service';
import { HandoversService } from './handovers.service';
import { createProjectsFixture, type ProjectsFixture } from './test/projects.fixture';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let f: ProjectsFixture;
let svc: HandoversService;
/** A second Sales user who owns none of the fixture's quotations (X3). */
let otherSales: string;

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 6 });
  f = await createProjectsFixture({ db: drizzle({ client: appPool }), ownerPool });
  svc = new HandoversService(
    f.db,
    f.audit,
    f.caller,
    f.lifecycle,
    f.notify as unknown as NotifyService,
  );
  otherSales = (
    await createStaffUser(ownerPool, { ...f.scope, idpOrgId: f.idpOrgId, roleKeys: ['sales'] })
  ).userId;
}, 120_000);

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  f.as('pmo');
  f.notify.notifyUser.mockClear();
  f.notify.notifyRole.mockClear();
});

/** The HTTP status and body of a refused call. */
async function refusal(
  p: Promise<unknown>,
): Promise<{ status: number; code: unknown; body: Record<string, unknown> }> {
  try {
    await p;
  } catch (error) {
    if (error instanceof HttpException) {
      const body = error.getResponse() as Record<string, unknown>;
      return { status: error.getStatus(), code: typeof body === 'object' ? body.code : body, body };
    }
    throw error;
  }
  throw new Error('expected a refusal, but the call succeeded');
}

/** A document of this entity whose only version has `status` (clean by default). */
async function seedDocument(
  ownerId: string,
  status: 'clean' | 'infected' = 'clean',
): Promise<string> {
  return f.systemTx(async (tx) => {
    const r = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.documents (tenant_id, organization_id, owner_type, owner_id)
          VALUES (${f.scope.tenantId}, ${f.scope.organizationId}, 'sales_order', ${ownerId}) RETURNING id`,
    );
    const id = r.rows[0]?.id;
    if (id === undefined) throw new Error('no document id');
    await tx.execute(sql`INSERT INTO app.document_versions
        (tenant_id, organization_id, document_id, version, filename, declared_mime, size_bytes, storage_key, status)
      VALUES (${f.scope.tenantId}, ${f.scope.organizationId}, ${id}, 1, 'contract.pdf', 'application/pdf', 2048,
              ${`${f.scope.tenantId}/${randomUUID()}`}, ${status})`);
    return id;
  });
}

/** Every item filled; the commercial terms carry `commercialDocs`. */
function fullChecklist(commercialDocs: string[]): HandoverChecklistEntry[] {
  return HANDOVER_CHECKLIST_ITEMS.map((item) => ({
    item,
    content: item === 'scope' ? 'Rebuild the website and the CMS' : `Notes on ${item}`,
    documentIds: item === 'commercial_terms' ? commercialDocs : [],
  }));
}

interface Drafted {
  h: HandoverDto;
  salesOrderId: string;
  quotationId: string;
  customerPartyId: string;
  docId: string;
}

/** A confirmed order and its draft handover, created as PMO. */
async function drafted(): Promise<Drafted> {
  const so = await f.seedConfirmedSalesOrder();
  const docId = await seedDocument(so.salesOrderId);
  f.as('pmo');
  const h = await svc.create({ salesOrderId: so.salesOrderId });
  return { h, ...so, docId };
}

/** A complete handover proposed to `pm`, submitted by PMO. */
async function submitted(): Promise<Drafted> {
  const d = await drafted();
  f.as('pmo');
  const saved = await svc.save(d.h.id, {
    expectedVersion: d.h.version,
    checklist: fullChecklist([d.docId]),
    proposedProjectManagerUserId: f.users.pm,
  });
  const h = await svc.submit(d.h.id, { expectedVersion: saved.version });
  return { ...d, h };
}

async function storedHandover(id: string) {
  const { rows } = await ownerPool.query<{
    status: string;
    checklist: unknown;
    return_count: number;
    escalated_at: Date | null;
    project_id: string | null;
  }>(
    'SELECT status, checklist, return_count, escalated_at, project_id FROM app.project_handovers WHERE id = $1',
    [id],
  );
  const row = rows[0];
  if (row === undefined) throw new Error('no handover row');
  return row;
}

async function auditOf(entityId: string): Promise<{ action: string; meta: unknown }[]> {
  const { rows } = await ownerPool.query<{ action: string; meta: unknown }>(
    'SELECT action, meta FROM audit.audit_events WHERE entity_id = $1 ORDER BY occurred_at, id',
    [entityId],
  );
  return rows;
}

describe('H9 create', () => {
  it('creates a draft for a confirmed order, copying customer and quotation, audited', async () => {
    const { h, salesOrderId, quotationId, customerPartyId } = await drafted();
    expect(h).toMatchObject({
      salesOrderId,
      quotationId,
      customerPartyId,
      status: 'draft',
      checklist: [],
      proposedProjectManagerUserId: null,
      returnCount: 0,
      projectId: null,
    });
    expect((await auditOf(h.id)).map((a) => a.action)).toContain('project.handover.created');
  });

  it('refuses an order that is not confirmed (409 sales_order_not_confirmed)', async () => {
    const customer = await f.seedCustomer();
    const tag = randomUUID().slice(0, 8);
    const draftOrderId = await f.systemTx(async (tx) => {
      const one = async (q: ReturnType<typeof sql>) => {
        const r = await tx.execute<{ id: string }>(q);
        const id = r.rows[0]?.id;
        if (id === undefined) throw new Error('no id');
        return id;
      };
      const { tenantId, organizationId } = f.scope;
      const opp =
        await one(sql`INSERT INTO app.opportunities (tenant_id, organization_id, number, name, customer_id)
          VALUES (${tenantId}, ${organizationId}, ${`DEAL-${tag}`}, 'Draft deal', ${customer}) RETURNING id`);
      const q =
        await one(sql`INSERT INTO app.quotations (tenant_id, organization_id, number, customer_party_id, opportunity_id)
          VALUES (${tenantId}, ${organizationId}, ${`QT-${tag}`}, ${customer}, ${opp}) RETURNING id`);
      const v = await one(sql`INSERT INTO app.quotation_versions
            (tenant_id, organization_id, quotation_id, revision_no, currency, issue_date, valid_until)
          VALUES (${tenantId}, ${organizationId}, ${q}, 1, 'NPR', '2026-11-09', '2026-12-09') RETURNING id`);
      return one(sql`INSERT INTO app.sales_orders
            (tenant_id, organization_id, customer_party_id, quotation_id, quotation_version_id, currency,
             subtotal, discount_amount, taxable_amount, tax_amount, total, fx_rate, amount_npr, credit_days)
          VALUES (${tenantId}, ${organizationId}, ${customer}, ${q}, ${v}, 'NPR', 1000, 0, 1000, 130, 1130, 1, 1130, 30)
          RETURNING id`);
    });
    expect(await refusal(svc.create({ salesOrderId: draftOrderId }))).toMatchObject({
      status: 409,
      code: 'sales_order_not_confirmed',
    });
  });

  it('refuses a second handover of one order (409 handover_exists), also from the unique constraint (X4)', async () => {
    const { h, salesOrderId, customerPartyId } = await drafted();
    expect(await refusal(svc.create({ salesOrderId }))).toMatchObject({
      status: 409,
      code: 'handover_exists',
    });
    const direct = f.projectTx((tx) =>
      tx.execute(sql`INSERT INTO app.project_handovers (tenant_id, organization_id, sales_order_id, customer_party_id)
          VALUES (${f.scope.tenantId}, ${f.scope.organizationId}, ${salesOrderId}, ${customerPartyId})`),
    );
    expect(await refusal(direct)).toMatchObject({ status: 409, code: 'handover_exists' });
    expect((await svc.list({ salesOrderId })).items.map((x) => x.id)).toEqual([h.id]);
  });
});

describe('H1-H3 submit', () => {
  it('H1 refuses an incomplete checklist (422 handover_incomplete with missing)', async () => {
    const d = await drafted();
    const partial = fullChecklist([d.docId]).filter((e) => e.item !== 'risks');
    partial.push({ item: 'risks', content: '   ', documentIds: [] });
    const saved = await svc.save(d.h.id, {
      expectedVersion: d.h.version,
      checklist: partial.filter((e) => e.item !== 'exclusions'),
      proposedProjectManagerUserId: f.users.pm,
    });
    const r = await refusal(svc.submit(d.h.id, { expectedVersion: saved.version }));
    expect(r).toMatchObject({ status: 422, code: 'handover_incomplete' });
    expect(r.body.missing).toEqual(['exclusions', 'risks']);
    expect((await storedHandover(d.h.id)).status).toBe('draft');
  });

  it('H2 needs commercial evidence, and every document must be live and clean', async () => {
    const d = await drafted();
    const trySubmit = async (checklist: HandoverChecklistEntry[]) => {
      const cur = await svc.get(d.h.id);
      const saved = await svc.save(d.h.id, {
        expectedVersion: cur.version,
        checklist,
        proposedProjectManagerUserId: f.users.pm,
      });
      return refusal(svc.submit(d.h.id, { expectedVersion: saved.version }));
    };
    expect(await trySubmit(fullChecklist([]))).toMatchObject({
      status: 422,
      code: 'handover_evidence_required',
    });
    expect(await trySubmit(fullChecklist([randomUUID()]))).toMatchObject({
      status: 422,
      code: 'invalid_evidence_document',
    });
    const infected = await seedDocument(d.salesOrderId, 'infected');
    expect(await trySubmit(fullChecklist([d.docId, infected]))).toMatchObject({
      status: 422,
      code: 'invalid_evidence_document',
    });
    // A bad document on another item is refused too.
    const other = fullChecklist([d.docId]).map((e) =>
      e.item === 'payment_plan' ? { ...e, documentIds: [infected] } : e,
    );
    expect(await trySubmit(other)).toMatchObject({
      status: 422,
      code: 'invalid_evidence_document',
    });
    expect((await storedHandover(d.h.id)).status).toBe('draft');
  });

  it('H2 matches evidence ids case-insensitively: an uppercase id of an infected document is refused', async () => {
    const d = await drafted();
    const infected = await seedDocument(d.salesOrderId, 'infected');
    const saved = await svc.save(d.h.id, {
      expectedVersion: d.h.version,
      checklist: fullChecklist([d.docId, infected.toUpperCase()]),
      proposedProjectManagerUserId: f.users.pm,
    });
    expect(await refusal(svc.submit(d.h.id, { expectedVersion: saved.version }))).toMatchObject({
      status: 422,
      code: 'invalid_evidence_document',
    });
    expect((await storedHandover(d.h.id)).status).toBe('draft');
  });

  it('H3 needs a proposed PM (422 project_manager_required) who is active staff', async () => {
    const d = await drafted();
    const saved = await svc.save(d.h.id, {
      expectedVersion: d.h.version,
      checklist: fullChecklist([d.docId]),
    });
    expect(await refusal(svc.submit(d.h.id, { expectedVersion: saved.version }))).toMatchObject({
      status: 422,
      code: 'project_manager_required',
    });
    expect(
      await refusal(
        svc.save(d.h.id, {
          expectedVersion: saved.version,
          checklist: fullChecklist([d.docId]),
          proposedProjectManagerUserId: randomUUID(),
        }),
      ),
    ).toMatchObject({ status: 422, code: 'invalid_project_manager' });
  });

  it('submits, records who and when, and notifies the proposed PM', async () => {
    const { h } = await submitted();
    expect(h).toMatchObject({ status: 'submitted', submittedByUserId: f.users.pmo });
    expect(h.submittedAt).not.toBeNull();
    expect(f.notify.notifyUser).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: f.users.pm, link: `/handovers/${h.id}` }),
    );
  });
});

describe('H4 frozen after submit', () => {
  it('refuses save (409 handover_not_editable) and keeps the stored checklist and documentIds', async () => {
    const { h, docId } = await submitted();
    const before = (await storedHandover(h.id)).checklist;
    expect(JSON.stringify(before)).toContain(docId);
    const evil = fullChecklist([await seedDocument(h.salesOrderId)]);
    expect(
      await refusal(svc.save(h.id, { expectedVersion: h.version, checklist: evil })),
    ).toMatchObject({ status: 409, code: 'handover_not_editable' });
    const after = await storedHandover(h.id);
    expect(after.checklist).toEqual(before);
    expect(
      (await svc.get(h.id)).checklist.find((e) => e.item === 'commercial_terms')?.documentIds,
    ).toEqual([docId]);
  });
});

describe('H5 return', () => {
  it('needs a reason (400 from the schema and the service)', async () => {
    expect(
      DecideHandoverBodySchema.safeParse({ decision: 'return', expectedVersion: 1, reason: ' ' })
        .success,
    ).toBe(false);
    const { h } = await submitted();
    f.as('pm');
    const r = await refusal(
      svc.decide(
        h.id,
        { decision: 'return', expectedVersion: h.version, reason: '' },
        randomUUID(),
      ),
    );
    expect(r.status).toBe(400);
  });

  it('counts returns; the 2nd alerts PMO and the Operations Head and sets escalated_at, the 1st does not', async () => {
    const { h } = await submitted();
    f.as('pm');
    const first = await svc.decide(
      h.id,
      { decision: 'return', expectedVersion: h.version, reason: 'Payment plan unclear' },
      randomUUID(),
    );
    expect(first).toMatchObject({
      status: 'returned',
      returnCount: 1,
      returnReason: 'Payment plan unclear',
      decidedByUserId: f.users.pm,
    });
    expect(f.notify.notifyRole).not.toHaveBeenCalled();
    expect((await storedHandover(h.id)).escalated_at).toBeNull();
    expect(f.notify.notifyUser).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: f.users.pmo, link: `/handovers/${h.id}` }),
    );

    f.as('pmo');
    const resubmitted = await svc.submit(h.id, { expectedVersion: first.version });
    f.as('pm');
    const second = await svc.decide(
      h.id,
      { decision: 'return', expectedVersion: resubmitted.version, reason: 'Still unclear' },
      randomUUID(),
    );
    expect(second.returnCount).toBe(2);
    expect((await storedHandover(h.id)).escalated_at).not.toBeNull();
    const roles = f.notify.notifyRole.mock.calls.map((c) => c[1] as unknown);
    expect(roles.sort()).toEqual(['operations_head', 'pmo']);
    for (const call of f.notify.notifyRole.mock.calls) {
      expect(call[2]).toMatchObject({ dedupeKey: `project.handover.escalated:${h.id}:2` });
    }
  });
});

describe('H6 only the proposed PM decides', () => {
  it('refuses another PM and PMO (403 not_assigned_project_manager)', async () => {
    const { h } = await submitted();
    for (const who of ['otherPm', 'pmo'] as const) {
      f.as(who);
      expect(
        await refusal(
          svc.decide(h.id, { decision: 'accept', expectedVersion: h.version }, randomUUID()),
        ),
      ).toMatchObject({ status: 403, code: 'not_assigned_project_manager' });
    }
    expect((await storedHandover(h.id)).status).toBe('submitted');
  });
});

describe('H7 reassign the proposed PM', () => {
  it('Management reassigns while submitted, audited with the reason; then only the new PM decides', async () => {
    const { h } = await submitted();
    f.as('pm');
    expect(
      await refusal(
        svc.reassignProjectManager(h.id, {
          expectedVersion: h.version,
          projectManagerUserId: f.users.otherPm,
          reason: 'Workload',
        }),
      ),
    ).toMatchObject({ status: 403 });
    f.as('management');
    const moved = await svc.reassignProjectManager(h.id, {
      expectedVersion: h.version,
      projectManagerUserId: f.users.otherPm,
      reason: 'Workload',
    });
    expect(moved.proposedProjectManagerUserId).toBe(f.users.otherPm);
    const audited = (await auditOf(h.id)).find(
      (a) => a.action === 'project.handover.pm_reassigned',
    );
    expect(audited?.meta).toMatchObject({ reason: 'Workload' });
    f.as('pm');
    expect(
      await refusal(
        svc.decide(h.id, { decision: 'accept', expectedVersion: moved.version }, randomUUID()),
      ),
    ).toMatchObject({ status: 403, code: 'not_assigned_project_manager' });
  });

  it('refuses a draft or accepted handover (409)', async () => {
    const d = await drafted();
    f.as('pmo');
    expect(
      await refusal(
        svc.reassignProjectManager(d.h.id, {
          expectedVersion: d.h.version,
          projectManagerUserId: f.users.otherPm,
          reason: 'Workload',
        }),
      ),
    ).toMatchObject({ status: 409, code: 'handover_not_reassignable' });
    const { h } = await submitted();
    f.as('pm');
    const accepted = await svc.decide(
      h.id,
      { decision: 'accept', expectedVersion: h.version },
      randomUUID(),
    );
    f.as('pmo');
    expect(
      await refusal(
        svc.reassignProjectManager(h.id, {
          expectedVersion: accepted.version,
          projectManagerUserId: f.users.otherPm,
          reason: 'Workload',
        }),
      ),
    ).toMatchObject({ status: 409, code: 'handover_not_reassignable' });
  });
});

describe('H8 accept', () => {
  it.each([
    ['goods', 'hardware'],
    ['service', 'service'],
    ['mixed', 'mixed'],
    [undefined, 'service'],
  ] as const)(
    'takes the project type from the order supply type (%s)',
    async (supplyType, expectedType) => {
      const order = await f.seedConfirmedSalesOrder(
        undefined,
        supplyType === undefined ? {} : { supplyType },
      );
      const docId = await seedDocument(order.salesOrderId);
      const handover = await svc.create({ salesOrderId: order.salesOrderId });
      const saved = await svc.save(handover.id, {
        expectedVersion: handover.version,
        checklist: fullChecklist([docId]),
        proposedProjectManagerUserId: f.users.pm,
      });
      const submitted = await svc.submit(handover.id, { expectedVersion: saved.version });
      f.as('pm');
      const accepted = await svc.decide(
        handover.id,
        { decision: 'accept', expectedVersion: submitted.version },
        randomUUID(),
      );
      if (accepted.projectId === null) throw new Error('no project');
      const { rows } = await ownerPool.query<{ type: string }>(
        'SELECT type FROM app.projects WHERE id = $1',
        [accepted.projectId],
      );
      expect(rows[0]?.type).toBe(expectedType);
    },
  );

  it('creates exactly one Draft project with its rows; same key replays, a new key is 409', async () => {
    const { h, salesOrderId, quotationId, customerPartyId } = await submitted();
    f.as('pm');
    const key = randomUUID();
    const accepted = await svc.decide(
      h.id,
      { decision: 'accept', expectedVersion: h.version },
      key,
    );
    expect(accepted).toMatchObject({ status: 'accepted', decidedByUserId: f.users.pm });
    const projectId = accepted.projectId;
    if (projectId === null) throw new Error('no project');

    const { rows: projectRows } = await ownerPool.query<Record<string, unknown>>(
      'SELECT * FROM app.projects WHERE handover_id = $1',
      [h.id],
    );
    expect(projectRows).toHaveLength(1);
    expect(projectRows[0]).toMatchObject({
      id: projectId,
      status: 'draft',
      origin: 'handover',
      customer_party_id: customerPartyId,
      sales_order_id: salesOrderId,
      quotation_id: quotationId,
      currency: 'NPR',
      fx_rate: '1.000000',
      contract_value: '1130.00',
      contract_value_npr: '1130.00',
      project_manager_user_id: f.users.pm,
      scope: 'Rebuild the website and the CMS',
    });
    const team = await ownerPool.query<{ user_id: string; project_role: string }>(
      'SELECT user_id, project_role FROM app.project_team_members WHERE project_id = $1',
      [projectId],
    );
    expect(team.rows).toEqual([{ user_id: f.users.pm, project_role: 'Project Manager' }]);
    const closure = await ownerPool.query<{ state: string }>(
      'SELECT state FROM app.project_closure_checklists WHERE project_id = $1',
      [projectId],
    );
    expect(closure.rows).toHaveLength(5);
    expect(closure.rows.every((r) => r.state === 'open')).toBe(true);
    const states = await ownerPool.query<{ name: string }>(
      'SELECT name FROM app.pm_states WHERE project_id = $1 ORDER BY sequence',
      [projectId],
    );
    expect(states.rows.map((r) => r.name)).toEqual(DEFAULT_PM_STATES.map((s) => s.name));
    expect((await storedHandover(h.id)).project_id).toBe(projectId);
    expect(f.notify.notifyUser).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ userId: f.users.pmo, link: `/handovers/${h.id}` }),
    );

    const replay = await svc.decide(h.id, { decision: 'accept', expectedVersion: h.version }, key);
    expect(replay.projectId).toBe(projectId);
    expect(
      await refusal(
        svc.decide(h.id, { decision: 'accept', expectedVersion: accepted.version }, randomUUID()),
      ),
    ).toMatchObject({ status: 409, code: 'handover_not_submitted' });
    const count = await ownerPool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.projects WHERE sales_order_id = $1',
      [salesOrderId],
    );
    expect(count.rows[0]?.n).toBe(1);
  });

  it('refuses a draft handover (409 handover_not_submitted)', async () => {
    const d = await drafted();
    f.as('pmo');
    const saved = await svc.save(d.h.id, {
      expectedVersion: d.h.version,
      checklist: fullChecklist([d.docId]),
      proposedProjectManagerUserId: f.users.pm,
    });
    f.as('pm');
    expect(
      await refusal(
        svc.decide(d.h.id, { decision: 'accept', expectedVersion: saved.version }, randomUUID()),
      ),
    ).toMatchObject({ status: 409, code: 'handover_not_submitted' });
  });
});

describe('X3 Sales own', () => {
  it('the quotation owner drafts, saves and submits; another Sales user cannot see or change it; PMO can', async () => {
    const so = await f.seedConfirmedSalesOrder();
    const docId = await seedDocument(so.salesOrderId);
    await f.systemTx((tx) =>
      tx.execute(
        sql`UPDATE app.quotations SET owner_user_id = ${f.users.sales} WHERE id = ${so.quotationId}`,
      ),
    );

    f.asUser(otherSales, 'sales');
    expect(await refusal(svc.create({ salesOrderId: so.salesOrderId }))).toMatchObject({
      status: 404,
    });

    f.as('sales');
    const h = await svc.create({ salesOrderId: so.salesOrderId });
    const saved = await svc.save(h.id, {
      expectedVersion: h.version,
      checklist: fullChecklist([docId]),
      proposedProjectManagerUserId: f.users.pm,
    });

    f.asUser(otherSales, 'sales');
    expect(await refusal(svc.get(h.id))).toMatchObject({ status: 404 });
    expect(
      await refusal(
        svc.save(h.id, { expectedVersion: saved.version, checklist: fullChecklist([docId]) }),
      ),
    ).toMatchObject({ status: 404 });
    expect(await refusal(svc.submit(h.id, { expectedVersion: saved.version }))).toMatchObject({
      status: 404,
    });
    expect((await svc.list()).items.map((x) => x.id)).not.toContain(h.id);

    f.as('sales');
    expect((await svc.list()).items.map((x) => x.id)).toContain(h.id);
    const sent = await svc.submit(h.id, { expectedVersion: saved.version });
    expect(sent).toMatchObject({ status: 'submitted', submittedByUserId: f.users.sales });

    // PMO (scope all) acts on a handover it does not own.
    const other = await drafted();
    f.as('pmo');
    const pmoSaved = await svc.save(other.h.id, {
      expectedVersion: other.h.version,
      checklist: fullChecklist([other.docId]),
      proposedProjectManagerUserId: f.users.pm,
    });
    expect(pmoSaved.checklist).toHaveLength(HANDOVER_CHECKLIST_ITEMS.length);
    expect((await svc.list()).items.map((x) => x.id)).toEqual(
      expect.arrayContaining([h.id, other.h.id]),
    );
  });

  it('only the current quotation owner reaches it: the order creator loses access when the quotation moves', async () => {
    const so = await f.seedConfirmedSalesOrder();
    const docId = await seedDocument(so.salesOrderId);
    await setOrderCreatorAndQuotationOwner(so.salesOrderId, so.quotationId, f.users.sales);

    f.as('sales');
    const h = await svc.create({ salesOrderId: so.salesOrderId });
    const saved = await svc.save(h.id, {
      expectedVersion: h.version,
      checklist: fullChecklist([docId]),
      proposedProjectManagerUserId: f.users.pm,
    });

    // The quotation moves to another Sales user; the creator of the order keeps no access.
    await moveQuotation(so.quotationId, otherSales);
    f.as('sales');
    expect((await svc.list()).items.map((x) => x.id)).not.toContain(h.id);
    expect((await svc.list({ salesOrderId: so.salesOrderId })).total).toBe(0);
    expect(await refusal(svc.get(h.id))).toMatchObject({ status: 404 });
    expect(
      await refusal(
        svc.save(h.id, { expectedVersion: saved.version, checklist: fullChecklist([docId]) }),
      ),
    ).toMatchObject({ status: 404 });
    expect(await refusal(svc.submit(h.id, { expectedVersion: saved.version }))).toMatchObject({
      status: 404,
    });
    expect((await storedHandover(h.id)).status).toBe('draft');

    // The current owner lists, reads, saves and submits it.
    f.asUser(otherSales, 'sales');
    expect((await svc.list()).items.map((x) => x.id)).toContain(h.id);
    expect((await svc.get(h.id)).id).toBe(h.id);
    const resaved = await svc.save(h.id, {
      expectedVersion: saved.version,
      checklist: fullChecklist([docId]),
    });
    const sent = await svc.submit(h.id, { expectedVersion: resaved.version });
    expect(sent).toMatchObject({ status: 'submitted', submittedByUserId: otherSales });

    // The creator of another order whose quotation someone else owns cannot start its handover.
    const so2 = await f.seedConfirmedSalesOrder();
    await setOrderCreatorAndQuotationOwner(so2.salesOrderId, so2.quotationId, f.users.sales);
    await moveQuotation(so2.quotationId, otherSales);
    f.as('sales');
    expect(await refusal(svc.create({ salesOrderId: so2.salesOrderId }))).toMatchObject({
      status: 404,
    });
  });
});

describe('contract link (C17)', () => {
  it("the project made at accept carries the order's contract", async () => {
    const { h, salesOrderId, customerPartyId } = await submitted();
    const contractId = await seedOrderContract(salesOrderId, customerPartyId, 'active');

    f.as('pm');
    const accepted = await svc.decide(
      h.id,
      { decision: 'accept', expectedVersion: h.version },
      randomUUID(),
    );
    if (accepted.projectId === null) throw new Error('no project');

    const project = await ownerPool.query<{ contract_id: string | null }>(
      'SELECT contract_id FROM app.projects WHERE id = $1',
      [accepted.projectId],
    );
    expect(project.rows[0]?.contract_id).toBe(contractId);

    const contract = await ownerPool.query<{ project_id: string | null }>(
      'SELECT project_id FROM app.contracts WHERE id = $1',
      [contractId],
    );
    expect(contract.rows[0]?.project_id).toBe(accepted.projectId);

    const audit = (await auditOf(h.id)).find((row) => row.action === 'project.handover.accepted');
    expect(audit?.meta).toMatchObject({ contractId });
  });

  it('a project without an order contract keeps null', async () => {
    const withoutContract = await submitted();
    f.as('pm');
    const acceptedWithout = await svc.decide(
      withoutContract.h.id,
      { decision: 'accept', expectedVersion: withoutContract.h.version },
      randomUUID(),
    );
    if (acceptedWithout.projectId === null) throw new Error('no project');
    const noContractProject = await ownerPool.query<{ contract_id: string | null }>(
      'SELECT contract_id FROM app.projects WHERE id = $1',
      [acceptedWithout.projectId],
    );
    expect(noContractProject.rows[0]?.contract_id).toBeNull();
    const cancelled = await submitted();
    await seedOrderContract(cancelled.salesOrderId, cancelled.customerPartyId, 'cancelled');
    f.as('pm');
    const acceptedWithCancelled = await svc.decide(
      cancelled.h.id,
      { decision: 'accept', expectedVersion: cancelled.h.version },
      randomUUID(),
    );
    if (acceptedWithCancelled.projectId === null) throw new Error('no project');
    const cancelledProject = await ownerPool.query<{ contract_id: string | null }>(
      'SELECT contract_id FROM app.projects WHERE id = $1',
      [acceptedWithCancelled.projectId],
    );
    expect(cancelledProject.rows[0]?.contract_id).toBeNull();
    const cancelledAudit = (await auditOf(cancelled.h.id)).find(
      (row) => row.action === 'project.handover.accepted',
    );
    const noContractAudit = (await auditOf(withoutContract.h.id)).find(
      (row) => row.action === 'project.handover.accepted',
    );
    expect([cancelledAudit?.meta, noContractAudit?.meta]).toEqual([
      expect.objectContaining({ contractId: null }),
      expect.objectContaining({ contractId: null }),
    ]);
  });
});

/** Makes `userId` the creator of the order and the owner of its quotation, and checks both landed. */
async function setOrderCreatorAndQuotationOwner(
  salesOrderId: string,
  quotationId: string,
  userId: string,
): Promise<void> {
  await f.systemTx(async (tx) => {
    await tx.execute(
      sql`UPDATE app.sales_orders SET created_by = ${userId} WHERE id = ${salesOrderId}`,
    );
    await tx.execute(
      sql`UPDATE app.quotations SET owner_user_id = ${userId} WHERE id = ${quotationId}`,
    );
  });
  const { rows } = await ownerPool.query<{
    created_by: string | null;
    owner_user_id: string | null;
  }>(
    `SELECT so.created_by, q.owner_user_id FROM app.sales_orders so
       JOIN app.quotations q ON q.id = so.quotation_id WHERE so.id = $1`,
    [salesOrderId],
  );
  expect(rows[0]).toEqual({ created_by: userId, owner_user_id: userId });
}

async function moveQuotation(quotationId: string, ownerUserId: string): Promise<void> {
  await f.systemTx((tx) =>
    tx.execute(
      sql`UPDATE app.quotations SET owner_user_id = ${ownerUserId} WHERE id = ${quotationId}`,
    ),
  );
}

let contractSequence = 0;

async function seedOrderContract(
  salesOrderId: string,
  customerPartyId: string,
  status: 'active' | 'cancelled',
): Promise<string> {
  const id = randomUUID();
  const sequence = ++contractSequence;
  await f.systemTx((tx) =>
    tx.execute(sql`
      INSERT INTO app.contracts
        (id, tenant_id, organization_id, number, seq, fiscal_year, contract_type, customer_party_id,
         sales_order_id, title, status, owner_user_id, created_by)
      VALUES (${id}, ${f.scope.tenantId}, ${f.scope.organizationId}, ${`CON-C17-${sequence}`}, ${sequence},
              '2083/84', 'nda', ${customerPartyId}, ${salesOrderId}, 'Support terms', ${status},
              ${f.users.sales}, ${f.users.sales})
    `),
  );
  return id;
}
