// Integration test of the purchase order acknowledgement (unit S07) on a real Postgres (Testcontainers, needs Docker).
// Real: migrations, PoAcknowledgementService on drizzle, AuditService, NotifyService (bell rows), EventsService,
// withIdempotency, the append-only trigger. Faked: the staff caller (a stub principal) and the email queue.
// Run: pnpm --filter @bos/api exec vitest run src/modules/procurement/orders/acknowledgement/po-acknowledgement.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { AcknowledgePurchaseOrderBody } from '@bos/contracts';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../../../platform/audit/audit.service';
import type { Principal } from '../../../../platform/authz/principal';
import type { InboxCaller } from '../../../portal-vendor/inbox/portal-vendor-inbox.service';
import type { PurchaseOrdersCaller } from '../purchase-orders.caller';
import {
  documentFor,
  errorOf,
  exec,
  issuedPo,
  newVersion,
  notifyOf,
  portalUser,
  setUp,
  staffPrincipal,
  tearDown,
  userActor,
  vendor,
  vendorPrincipal,
  type Harness,
  type TestVendor,
} from './acknowledgement.test-harness';
import { PoAcknowledgementOwnerPolicy } from './po-acknowledgement-owner.policy';
import { PO_ACK_OWNER_TYPE } from './po-acknowledgement.rules';
import { PoAcknowledgementService } from './po-acknowledgement.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let h: Harness;
let service: PoAcknowledgementService;
const current: { staff: Principal | null } = { staff: null };
/** What the approvals inbox returns for the current staff principal (approvesPo). */
const inbox: { items: { requestId: string }[] } = { items: [] };

let vendorA: TestVendor;
let vendorB: TestVendor;
let userA: string;
let userB: string;

/** The vendor `v` (portal user `userId`) answers `poId`. */
const answer = (
  v: TestVendor,
  userId: string,
  poId: string,
  body: AcknowledgePurchaseOrderBody,
  key: string = randomUUID(),
) =>
  service.acknowledgeForVendor(
    { scope: h.scopeA, actor: userActor(userId) } satisfies InboxCaller,
    vendorPrincipal(h, v, userId),
    poId,
    body,
    key,
  );

const rowsOf = async (poId: string) =>
  (
    await h.ownerPool.query<{
      version_no: number;
      decision: string;
      acknowledged_by_user_id: string | null;
      recorded_by_staff_id: string | null;
      evidence_document_id: string | null;
    }>(
      `SELECT version_no, decision, acknowledged_by_user_id, recorded_by_staff_id, evidence_document_id
         FROM app.purchase_order_acknowledgements WHERE purchase_order_id = $1 ORDER BY version_no`,
      [poId],
    )
  ).rows;

const poStatusOf = async (poId: string) =>
  (
    await h.ownerPool.query<{ status: string }>(
      'SELECT status FROM app.purchase_orders WHERE id = $1',
      [poId],
    )
  ).rows[0]!.status;

/** A pending emergency-review approval request about `poId`, with its workflow definition and version. */
async function pendingReviewOf(poId: string): Promise<string> {
  const { tenantId, organizationId } = h.scopeA;
  const { rows: def } = await exec(
    h,
    h.scopeA,
    sql`INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
        VALUES (${tenantId}, ${organizationId}, ${`review-${randomUUID()}`}, 'Review',
                ${`emergency_review-${randomUUID()}`})
        RETURNING id`,
  );
  const { rows: ver } = await exec(
    h,
    h.scopeA,
    sql`INSERT INTO app.workflow_versions (tenant_id, organization_id, definition_id, version, spec)
        VALUES (${tenantId}, ${organizationId}, ${(def[0] as { id: string }).id}, 1, '{}')
        RETURNING id`,
  );
  const { rows: req } = await exec(
    h,
    h.scopeA,
    sql`INSERT INTO app.approval_requests (tenant_id, organization_id, definition_id, workflow_version_id,
          document_type, document_id, document_number, title, snapshot, snapshot_sha256, facts,
          requester_user_id, sod_user_ids, status, current_seq)
        VALUES (${tenantId}, ${organizationId}, ${(def[0] as { id: string }).id}, ${(ver[0] as { id: string }).id},
                'emergency_review', ${poId}, 'REVIEW-1', 'Review', '{}', sha256('snapshot'::bytea), '{}',
                ${h.staffId}, ${`{${h.staffId}}`}::uuid[], 'pending', 1)
        RETURNING id`,
  );
  return (req[0] as { id: string }).id;
}

beforeAll(async () => {
  h = await setUp(drizzle);
  const caller: PurchaseOrdersCaller = {
    current: () => {
      if (current.staff === null) throw new Error('no staff principal');
      return { scope: h.scopeA, actor: userActor(h.staffId), principal: current.staff };
    },
  };
  service = new PoAcknowledgementService(h.db, new AuditService(h.db), notifyOf(h), caller, {
    inbox: () => Promise.resolve(inbox.items),
  });
  current.staff = staffPrincipal(h, [['procurement.po.issue', 'all']]);
  vendorA = await vendor(h);
  vendorB = await vendor(h);
  userA = (await portalUser(h, vendorA)).userId;
  userB = (await portalUser(h, vendorB)).userId;
});

afterAll(async () => {
  await tearDown(h);
});

describe('vendor answers', () => {
  it('I1 the vendor acknowledges its current version', async () => {
    const po = await issuedPo(h, vendorA.partyId);
    const got = await answer(vendorA, userA, po, {
      versionNo: 1,
      decision: 'acknowledged',
      promisedOn: '2026-11-20',
    });
    expect(got).toMatchObject({ versionNo: 1, state: 'acknowledged', promisedOn: '2026-11-20' });
    const rows = await rowsOf(po);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.acknowledged_by_user_id).toBe(userA);
    const audit = await h.ownerPool.query(
      `SELECT 1 FROM audit.audit_events WHERE tenant_id = $1 AND entity_type = 'purchase_orders'
          AND entity_id = $2 AND action = 'procurement.po.acknowledged'`,
      [h.scopeA.tenantId, po],
    );
    expect(audit.rowCount).toBe(1);
    const events = await h.ownerPool.query<{ type: string }>(
      'SELECT type FROM app.domain_events WHERE entity_id = $1',
      [po],
    );
    expect(events.rows.map((r) => r.type)).toEqual(['purchase_order.acknowledged']);
  });

  it("I2 another vendor's PO is 404", async () => {
    const po = await issuedPo(h, vendorA.partyId);
    const foreign = await errorOf(
      answer(vendorB, userB, po, { versionNo: 1, decision: 'acknowledged' }),
    );
    const unknown = await errorOf(
      answer(vendorB, userB, randomUUID(), { versionNo: 1, decision: 'acknowledged' }),
    );
    expect(foreign.status).toBe(404);
    expect(foreign).toEqual(unknown);
    expect(await rowsOf(po)).toEqual([]);
  });

  it("I2b an order of another entity is 404 in this entity's session, as the portal read is", async () => {
    const both = await vendor(h, [h.scopeA, h.scopeB]);
    const user = (await portalUser(h, both)).userId;
    const poB = await issuedPo(h, both.partyId, h.scopeB);
    const e = await errorOf(answer(both, user, poB, { versionNo: 1, decision: 'acknowledged' }));
    expect(e.status).toBe(404);
    expect(await rowsOf(poB)).toEqual([]);
  });

  it('I3 a stale version is 409', async () => {
    const po = await issuedPo(h, vendorA.partyId);
    await newVersion(h, po);
    const e = await errorOf(answer(vendorA, userA, po, { versionNo: 1, decision: 'acknowledged' }));
    expect(e.status).toBe(409);
    expect(e.body).toMatchObject({ code: 'version_superseded' });
  });

  it('I4 a new version resets to awaiting', async () => {
    const po = await issuedPo(h, vendorA.partyId);
    await answer(vendorA, userA, po, { versionNo: 1, decision: 'acknowledged' });
    await newVersion(h, po);
    expect(await service.stateFor(h.scopeA, po)).toMatchObject({ versionNo: 2, state: 'awaiting' });
    const v2 = await answer(vendorA, userA, po, { versionNo: 2, decision: 'acknowledged' });
    expect(v2).toMatchObject({ versionNo: 2, state: 'acknowledged' });
  });

  it('I5 a second answer is refused, the same key replays', async () => {
    const po = await issuedPo(h, vendorA.partyId);
    const key = randomUUID();
    const body = { versionNo: 1, decision: 'acknowledged' } as const;
    const first = await answer(vendorA, userA, po, body, key);
    const again = await answer(vendorA, userA, po, body, key);
    expect(again).toEqual(first);
    expect(await rowsOf(po)).toHaveLength(1);
    const e = await errorOf(answer(vendorA, userA, po, body));
    expect(e.status).toBe(409);
    expect(e.body).toMatchObject({
      code: 'conflict',
      message: 'This purchase order version has already been answered.',
    });
  });

  it('I6 cannot fulfil notifies the issuer and changes nothing else', async () => {
    const po = await issuedPo(h, vendorA.partyId);
    await answer(vendorA, userA, po, { versionNo: 1, decision: 'cannot_fulfil', note: 'No stock' });
    const bell = await h.ownerPool.query<{ user_id: string }>(
      'SELECT user_id FROM app.notifications WHERE tenant_id = $1 AND dedupe_key = $2',
      [h.scopeA.tenantId, `purchase_order:${po}:cannot_fulfil:1`],
    );
    expect(bell.rows).toEqual([{ user_id: h.staffId }]);
    expect(await poStatusOf(po)).toBe('issued');
  });
});

describe('staff record', () => {
  const recordBody = (evidenceDocumentId: string) =>
    ({ versionNo: 1, decision: 'acknowledged', evidenceDocumentId }) as const;

  it('I7 staff record needs a proof file', async () => {
    const po = await issuedPo(h, vendorA.partyId);
    const otherOwner = await documentFor(h, h.scopeA, 'purchase_order_version', po);
    const missing = await errorOf(service.record(po, recordBody(otherOwner), randomUUID()));
    expect(missing.status).toBe(422);
    expect(missing.body).toMatchObject({ code: 'evidence_required' });
    const scanning = await documentFor(h, h.scopeA, PO_ACK_OWNER_TYPE, po, 'quarantined');
    const notClean = await errorOf(service.record(po, recordBody(scanning), randomUUID()));
    expect(notClean.status).toBe(422);
    expect(notClean.body).toMatchObject({
      code: 'evidence_required',
      message: 'The proof file is still being checked. Try again in a moment.',
    });
    expect(await rowsOf(po)).toEqual([]);
  });

  it('I8 staff record with a clean proof', async () => {
    const po = await issuedPo(h, vendorA.partyId);
    const proof = await documentFor(h, h.scopeA, PO_ACK_OWNER_TYPE, po);
    const view = await service.record(po, recordBody(proof), randomUUID());
    expect(view.state).toBe('acknowledged');
    expect(view.recordedByStaffName).not.toBeNull();
    expect(view.acknowledgedByName).toBeNull();
    expect(view.evidenceDocumentId).toBe(proof);
  });

  it('I8b a proof an answer cites can no longer be removed or replaced', async () => {
    const po = await issuedPo(h, vendorA.partyId);
    const proof = await documentFor(h, h.scopeA, PO_ACK_OWNER_TYPE, po);
    const spare = await documentFor(h, h.scopeA, PO_ACK_OWNER_TYPE, po);
    await service.record(po, recordBody(proof), randomUUID());
    const policy = new PoAcknowledgementOwnerPolicy(h.db);
    expect(await policy.canAttach(h.scopeA, po, undefined, proof)).toBe(false);
    expect(await policy.canAttach(h.scopeA, po, undefined, spare)).toBe(true);
    expect(await policy.canAttach(h.scopeA, po)).toBe(true);
  });

  it('I9 an infected proof is 409', async () => {
    const po = await issuedPo(h, vendorA.partyId);
    const proof = await documentFor(h, h.scopeA, PO_ACK_OWNER_TYPE, po, 'infected');
    const e = await errorOf(service.record(po, recordBody(proof), randomUUID()));
    expect(e.status).toBe(409);
    expect(e.body).toMatchObject({ code: 'document_infected' });
  });

  it('I10 a closed PO cannot be answered', async () => {
    const po = await issuedPo(h, vendorA.partyId);
    await exec(h, h.scopeA, sql`UPDATE app.purchase_orders SET status = 'closed' WHERE id = ${po}`);
    const e = await errorOf(answer(vendorA, userA, po, { versionNo: 1, decision: 'acknowledged' }));
    expect(e.status).toBe(409);
    expect(e.body).toMatchObject({ code: 'invalid_transition' });
  });
});

describe('reads', () => {
  it('I11 rows are append-only', async () => {
    const po = await issuedPo(h, vendorA.partyId);
    await answer(vendorA, userA, po, { versionNo: 1, decision: 'acknowledged' });
    for (const statement of [
      `UPDATE app.purchase_order_acknowledgements SET note = 'x' WHERE purchase_order_id = $1`,
      'DELETE FROM app.purchase_order_acknowledgements WHERE purchase_order_id = $1',
    ]) {
      const client = await h.ownerPool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('bos.tenant_id', $1, true)`, [h.scopeA.tenantId]);
        const failure = await client.query(statement, [po]).then(
          () => undefined,
          (error: { code?: string; constraint?: string }) => error,
        );
        expect(failure).toMatchObject({
          code: '23514',
          constraint: 'purchase_order_acknowledgements_append_only',
        });
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    }
  });

  it('I12 staff read follows the PO detail rule exactly', async () => {
    const po = await issuedPo(h, vendorA.partyId);
    try {
      // No PO grant: 404, as the PO detail answers.
      current.staff = staffPrincipal(h, [['documents.read', 'all']]);
      expect((await errorOf(service.getForStaff(po))).status).toBe(404);
      // procurement.pr.read reach alone opens the request, not the order: 404 too.
      current.staff = staffPrincipal(h, [['procurement.pr.read', 'all']]);
      expect((await errorOf(service.getForStaff(po))).status).toBe(404);
      // A PO grant that reaches the order opens it.
      current.staff = staffPrincipal(h, [['procurement.po.issue', 'all']]);
      expect(await service.getForStaff(po)).toMatchObject({ versionNo: 1, state: 'awaiting' });
      // The pending approver of a review about the order, with no order grant, opens it (approvesPo).
      const requestId = await pendingReviewOf(po);
      current.staff = { ...staffPrincipal(h, [['documents.read', 'all']]), userId: h.approverId };
      inbox.items = [{ requestId }];
      expect(await service.getForStaff(po)).toMatchObject({ versionNo: 1, state: 'awaiting' });
      // Not in their inbox: 404 again.
      inbox.items = [];
      expect((await errorOf(service.getForStaff(po))).status).toBe(404);
    } finally {
      inbox.items = [];
      current.staff = staffPrincipal(h, [['procurement.po.issue', 'all']]);
    }
  });
});
