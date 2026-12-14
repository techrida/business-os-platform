// Integration tests of the delivery-hold release (F1-Q32, D56; R4c1 Q4) on a real Postgres: migration 0155's table,
// its final-row guard and audit trigger, the live `sales.delivery_hold.management_npr` setting, the idempotency
// table and the audit log. Orders are confirmed from quotations the quotation unit really writes (drafted, moved
// to Sent along 0016's transitions, accepted by RecordOutcomeService), so `created_by` is what confirm writes.
// Faked: the request context and authz.assert (the real pure can() on a principal whose grants are the real role
// defaults). Every answer is parsed with the contract schema the workspace parses it with, and every refusal goes
// through the real ErrorBodyFilter, so a test sees only the `reason` an HTTP client would get.
// The golden order is NPR 5,045,450.00, so the threshold is moved to sit at, or one paisa below, that amount.
// Run: pnpm --filter @bos/api exec vitest run src/modules/sales-orders/sales-order-delivery-release.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  ErrorBodySchema,
  SalesOrderDetailSchema,
  type Permission,
  type QuotationDto,
  type RoleKey,
  type SalesOrderDetail,
  type Scope,
} from '@bos/contracts';
import {
  createStaffUser,
  createTenantWithEntity,
  opportunities,
  quotationVersions,
  salesOrders,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException, HttpException, type ArgumentsHost } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { AuthzService } from '../../platform/authz/authz.service';
import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import { RoleCache } from '../../platform/authz/role-cache';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import type { NotifyService } from '../../platform/notify/notify.service';
import { CurrencyEnabledService } from '../../platform/settings/currency-enabled';
import { DELIVERY_HOLD_THRESHOLD_KEY } from '../../platform/settings/delivery-hold';
import type { MoneyService } from '../../platform/settings/money.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import { SettingsService } from '../../platform/settings/settings.service';
import { ErrorBodyFilter } from '../../platform/tenancy/error-body.filter';
import { LedgerService } from '../ledger/ledger.service';
import { LeadLostReasonsService } from '../leads/lost-reasons.service';
import { OpportunitiesService } from '../opportunities/opportunities.service';
import { DraftingService } from '../quotations/drafting/drafting.service';
import {
  GOLDEN_ISSUE_DATE,
  seedOtherStaffUser,
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../quotations/drafting/quotation.fixture';
import { QuotationOutcomeService } from '../quotations/outcome/quotation-outcome.service';
import { RecordOutcomeService } from '../quotations/outcome/record-outcome.service';
import { PricingService } from '../quotations/pricing/pricing.service';
import { SalesOrdersService } from './sales-orders.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const NOW = new Date('2026-11-20T20:00:00Z');
const DECIDED_ON = '2026-11-21';
/** The golden order's NPR amount: 4,465,000.00 + 13% VAT. */
const AMOUNT_NPR = '5045450.00';
const ONE_PAISA_BELOW = '5045449.99';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: QuotationFixtureDb;
let f: QuotationFixture;
let scopeA: TxScope;
let scopeB: TxScope;
let drafting: DraftingService;
let recorder: RecordOutcomeService;
let settings: SettingsService;
let opportunitiesService: OpportunitiesService;
let service: SalesOrdersService;
/** Staff users who never created an order here: they act as Finance, Management and Founder. */
let financeUser: string;
let managementUser: string;
let founderUser: string;

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
const current: { scope: TxScope; role: RoleKey; userId?: string | undefined } = {
  scope: { tenantId: '', organizationId: '' },
  role: 'sales',
};
/** The fixture's quotation owner confirms every order, so they are its creator (`created_by`). */
const callerId = () => current.userId ?? f.ownerUserId;

const principalNow = (): Principal => ({
  userId: callerId(),
  zitadelUserId: `z-${callerId()}`,
  ...current.scope,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  roles: [current.role],
  departmentId: null,
  status: 'active',
  grants: grantsOf(current.role),
});
const caller = {
  current: () => ({
    scope: current.scope,
    actor: { kind: 'user' as const, id: callerId(), correlationId: 'test-corr' },
    principal: principalNow(),
  }),
};
const authz = {
  assert: (action: Permission, ref?: Parameters<typeof can>[2]) => {
    const d = can(principalNow(), action, ref);
    if (!d.allowed) {
      throw new ForbiddenException({ code: 'forbidden', message: 'Forbidden', reason: d.reason });
    }
  },
};
const money = {
  toNprSnapshot: () => Promise.reject(new Error('MoneyService is not used for NPR quotations')),
} as unknown as MoneyService;
const notify = {
  notifyUser: vi.fn(() => Promise.resolve()),
  notifyRole: vi.fn(() => Promise.resolve()),
  nudge: vi.fn(() => Promise.resolve()),
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 8 });
  db = drizzle({ client: appPool });

  f = await seedQuotationFixture(db);
  scopeA = { tenantId: f.tenantId, organizationId: f.entityId };
  scopeB = { tenantId: f.tenantId, organizationId: f.otherEntityId };
  current.scope = scopeA;
  const audit = new AuditService(db);
  settings = new SettingsService(db);
  drafting = new DraftingService(
    db,
    new NumberingService(),
    new PricingService(money),
    authz as unknown as AuthzService,
    audit,
    caller,
    new CurrencyEnabledService(settings),
  );
  opportunitiesService = new OpportunitiesService(
    db,
    authz as unknown as AuthzService,
    audit,
    caller,
    new LeadLostReasonsService(db, audit, caller),
  );
  const outcomes = new QuotationOutcomeService(
    settings,
    opportunitiesService,
    notify as unknown as NotifyService,
    audit,
    () => NOW,
  );
  recorder = new RecordOutcomeService(
    db,
    outcomes,
    authz as unknown as AuthzService,
    notify as unknown as NotifyService,
    caller,
  );
  service = new SalesOrdersService(
    db,
    settings,
    new NumberingService(),
    audit,
    new LedgerService(),
    caller,
    () => NOW,
  );
  financeUser = await seedOtherStaffUser(db, f);
  managementUser = await seedOtherStaffUser(db, f);
  founderUser = await seedOtherStaffUser(db, f);
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(async () => {
  current.scope = scopeA;
  current.role = 'sales';
  current.userId = undefined;
  await resetTeam();
});

// ---------------------------------------------------------------------------------------- helpers

const as = (role: RoleKey, userId?: string) => {
  current.role = role;
  current.userId = userId;
};

async function setThreshold(value: string): Promise<void> {
  await withTx(db, scopeA, { kind: 'user', id: f.ownerUserId, correlationId: 'test-setup' }, (tx) =>
    settings.set(tx, DELIVERY_HOLD_THRESHOLD_KEY, value),
  );
}

/** What the API's ErrorBodyFilter would send for `exception`: its status and the parsed ErrorBody. */
function throughFilter(exception: HttpException) {
  const out: { status?: number; body?: unknown } = {};
  const req = { method: 'POST', path: '/v1/sales-orders/x/delivery-release', headers: {} };
  const res = {
    headersSent: false,
    setHeader: () => undefined,
    status(code: number) {
      out.status = code;
      return this;
    },
    json(body: unknown) {
      out.body = body;
    },
  };
  const host = {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  } as unknown as ArgumentsHost;
  new ErrorBodyFilter().catch(exception, host);
  return { status: out.status, body: ErrorBodySchema.parse(out.body) };
}

/** The refusal as an HTTP client sees it; anything that is not an HttpException is rethrown, not hidden. */
async function refusal(
  promise: Promise<unknown>,
): Promise<{ status: number | undefined; code: string; reason: unknown }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      const { status, body } = throughFilter(error);
      return { status, code: body.error.code, reason: body.error.reason };
    }
    throw error;
  }
  throw new Error('expected the call to fail');
}

/** A 5,045,450.00 quotation accepted by Sales; acceptance drafts its order (F1-Q25). */
async function acceptedQuotation(): Promise<QuotationDto> {
  const held = { role: current.role, userId: current.userId };
  as('sales');
  const [deal] = await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx
      .insert(opportunities)
      .values({
        ...scopeA,
        number: `DEAL-${randomUUID().slice(0, 8)}`,
        name: 'Acme platform',
        customerId: f.customerPartyId,
        ownerUserId: f.ownerUserId,
        stage: 'qualified',
      })
      .returning({ id: opportunities.id }),
  );
  const q = await drafting.create(
    {
      supplyType: 'service',
      opportunityId: deal!.id,
      currency: 'NPR',
      issueDate: GOLDEN_ISSUE_DATE,
      validUntil: '2026-12-09',
      lines: [
        {
          description: 'Platform build',
          uom: 'lot',
          quantity: '1',
          unitPrice: '4465000.00',
          taxCodeId: f.taxCodeVat13Id,
        },
      ],
    },
    `create-${randomUUID()}`,
  );
  const versionId = q.currentVersionId;
  await withTx(db, scopeA, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`UPDATE app.quotation_versions
             SET status = 'submitted', submitted_at = now(), version = version + 1,
                 content_sha256 = sha256('content'::bytea), snapshot_sha256 = sha256('snapshot'::bytea)
           WHERE id = ${versionId}`,
    );
    await tx.execute(
      sql`UPDATE app.quotation_versions SET status = 'approved', approved_at = now(), version = version + 1
           WHERE id = ${versionId}`,
    );
    await tx.execute(
      sql`UPDATE app.quotation_versions SET status = 'sent', sent_at = now(), version = version + 1
           WHERE id = ${versionId}`,
    );
    await opportunitiesService.markQuotationSent(tx, q.opportunityId);
  });
  const [version] = await db
    .select({ version: quotationVersions.version })
    .from(quotationVersions)
    .where(eq(quotationVersions.id, versionId));
  await recorder.record(
    q.id,
    versionId,
    {
      outcome: 'accepted',
      decidedOn: DECIDED_ON,
      evidenceKinds: ['signed_quote'],
      expectedVersion: version!.version,
    },
    `accept-${randomUUID()}`,
  );
  as(held.role, held.userId);
  return q;
}

/** A confirmed golden order, confirmed by the fixture's quotation owner (so they are its creator). */
async function confirmedOrder(): Promise<string> {
  const q = await acceptedQuotation();
  const held = { role: current.role, userId: current.userId };
  as('sales');
  const detail = await service.confirmFromQuotation(
    { quotationVersionId: q.currentVersionId, evidenceDocumentIds: [] },
    `so-${randomUUID()}`,
  );
  as(held.role, held.userId);
  expect(detail.order.status).toBe('confirmed');
  return detail.order.id;
}

const parsed = (detail: SalesOrderDetail) => SalesOrderDetailSchema.parse(detail);
const release = (orderId: string, reason = 'Customer collects on site today', key?: string) =>
  service.releaseDelivery(orderId, { reason }, key ?? `release-${randomUUID()}`);
const detailOf = async (orderId: string) => parsed(await service.detail(orderId));

const releaseRows = async (orderId: string) =>
  (
    await ownerPool.query<{
      released_by_user_id: string;
      order_amount_npr: string;
      threshold_npr: string;
    }>(
      'SELECT released_by_user_id, order_amount_npr, threshold_npr FROM app.sales_order_delivery_releases WHERE sales_order_id = $1',
      [orderId],
    )
  ).rows;
const releaseAudits = async (orderId: string) =>
  (
    await ownerPool.query<{ after: Record<string, unknown> }>(
      `SELECT after FROM audit.audit_events WHERE entity_id = $1 AND action = 'sales_order.delivery_released'`,
      [orderId],
    )
  ).rows;
/** The audit rows of a release under either action: the usual one and the small-team one. */
const anyReleaseAudits = async (orderId: string) =>
  (
    await ownerPool.query<{ action: string; after: Record<string, unknown> }>(
      `SELECT action, after FROM audit.audit_events WHERE entity_id = $1
          AND action IN ('sales_order.delivery_released', 'sales_order.delivery_released_sole_eligible')`,
      [orderId],
    )
  ).rows;

/**
 * Who else may release is read from the database (`app.user_roles`, the user's status and lock), not from the fake
 * principal. The seeded users start with no mirror roles, so nobody else is eligible until a test gives roles.
 */
async function giveRoles(userId: string, roles: readonly RoleKey[]): Promise<void> {
  await withTx(db, scopeA, systemActor('test'), async (tx) => {
    for (const role of roles) {
      await tx.execute(
        sql`INSERT INTO app.user_roles (tenant_id, user_id, role_key) VALUES (${f.tenantId}, ${userId}, ${role})`,
      );
    }
  });
}

/** An admin lock (0125): status 'inactive' with lock_reason 'admin'. */
async function lockUser(userId: string): Promise<void> {
  await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx.execute(
      sql`UPDATE app.users SET status = 'inactive', lock_reason = 'admin', locked_at = now()
           WHERE tenant_id = ${f.tenantId} AND id = ${userId}`,
    ),
  );
}

/** A timed lock after too many failed sign-ins (0125): status 'inactive', lock_reason 'failed_sign_ins'. */
async function lockAfterFailedSignIns(userId: string): Promise<void> {
  await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx.execute(
      sql`UPDATE app.users SET status = 'inactive', lock_reason = 'failed_sign_ins', locked_at = now(),
                 locked_until = now() + interval '15 minutes'
           WHERE tenant_id = ${f.tenantId} AND id = ${userId}`,
    ),
  );
}

/** A deactivated user: status 'inactive' with no lock. `resetTeam` does not undo it; use a fresh user. */
async function deactivateUser(userId: string): Promise<void> {
  await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx.execute(
      sql`UPDATE app.users SET status = 'inactive' WHERE tenant_id = ${f.tenantId} AND id = ${userId}`,
    ),
  );
}

/** Every test starts with no mirror roles and nobody locked in the tenant, so nobody else may release. */
async function resetTeam(): Promise<void> {
  await withTx(db, scopeA, systemActor('test'), async (tx) => {
    await tx.execute(sql`DELETE FROM app.user_roles WHERE tenant_id = ${f.tenantId}`);
    await tx.execute(
      sql`UPDATE app.users SET status = 'active', lock_reason = NULL, locked_at = NULL, locked_until = NULL
           WHERE tenant_id = ${f.tenantId} AND lock_reason IS NOT NULL`,
    );
  });
}

/** The seeded user's display name; never null, so a broken join to users cannot pass as null === null. */
const displayNameOf = async (userId: string) => {
  const name = (
    await ownerPool.query<{ display_name: string | null }>(
      'SELECT display_name FROM app.users WHERE id = $1',
      [userId],
    )
  ).rows[0]!.display_name;
  expect(name).toMatch(/^staff /);
  return name;
};

// ------------------------------------------------------------------------------------------ release

describe('SalesOrdersService.releaseDelivery (F1-Q32)', () => {
  it('lets Finance release at the threshold, flips deliveryReleased, writes the row and the audit, and replays', async () => {
    await setThreshold(AMOUNT_NPR);
    const orderId = await confirmedOrder();

    as('finance', financeUser);
    const before = await detailOf(orderId);
    expect(before.deliveryReleased).toBe(false);
    expect(before.deliveryRelease).toBeNull();
    expect(before.can?.releaseDelivery).toBe(true);
    expect(before.can?.releaseDeliveryBlockedBy).toBeNull();
    expect(before.can?.releaseDeliveryAllowedRoles).toEqual(['finance', 'founder']);

    const key = `release-${randomUUID()}`;
    const after = parsed(await release(orderId, 'Customer collects on site today', key));
    expect(after.deliveryReleased).toBe(true);
    expect(after.deliveryRelease).toEqual({
      kind: 'override',
      releasedAt: NOW.toISOString(),
      releasedByName: await displayNameOf(financeUser),
      reason: 'Customer collects on site today',
    });
    expect(after.can?.releaseDelivery).toBe(false);
    // Released: nothing is left to release, so nothing blocks it and no role is named.
    expect(after.can?.releaseDeliveryBlockedBy).toBeNull();
    expect(after.can?.releaseDeliveryAllowedRoles).toEqual([]);

    // The releaser reads it back on the detail, as does the order's creator.
    expect((await detailOf(orderId)).deliveryRelease?.kind).toBe('override');
    as('sales');
    const asCreator = await detailOf(orderId);
    expect(asCreator.deliveryReleased).toBe(true);
    expect(asCreator.deliveryRelease?.reason).toBe('Customer collects on site today');

    expect(await releaseRows(orderId)).toEqual([
      {
        released_by_user_id: financeUser,
        order_amount_npr: AMOUNT_NPR,
        threshold_npr: AMOUNT_NPR,
      },
    ]);
    const audits = await releaseAudits(orderId);
    expect(audits).toHaveLength(1);
    expect(audits[0]!.after).toMatchObject({
      deliveryReleased: true,
      reason: 'Customer collects on site today',
      amountNpr: AMOUNT_NPR,
      thresholdNpr: AMOUNT_NPR,
      releaserRoles: ['finance'],
      allowedRoles: ['finance', 'founder'],
    });

    // The same key replays the answer and writes nothing more.
    as('finance', financeUser);
    const replay = parsed(await release(orderId, 'Customer collects on site today', key));
    expect(replay.deliveryRelease).toEqual(after.deliveryRelease);
    expect(await releaseRows(orderId)).toHaveLength(1);
    expect(await releaseAudits(orderId)).toHaveLength(1);

    // A new key on a released order is a 409; the row stays the one record.
    expect(await refusal(release(orderId, 'Again'))).toMatchObject({
      status: 409,
      code: 'delivery_already_released',
    });
    as('founder', founderUser);
    expect(await refusal(release(orderId, 'Again'))).toMatchObject({
      status: 409,
      code: 'delivery_already_released',
    });
    expect(await releaseRows(orderId)).toHaveLength(1);
  });

  it('refuses Finance one paisa above the threshold and lets Management release it', async () => {
    await setThreshold(ONE_PAISA_BELOW);
    const orderId = await confirmedOrder();

    as('finance', financeUser);
    expect((await detailOf(orderId)).can).toMatchObject({
      releaseDelivery: false,
      releaseDeliveryBlockedBy: 'amount',
      releaseDeliveryAllowedRoles: ['management', 'founder'],
    });
    expect(await refusal(release(orderId))).toEqual({
      status: 403,
      code: 'forbidden',
      reason: 'role_cannot_release_amount',
    });
    expect(await releaseRows(orderId)).toHaveLength(0);

    as('management', managementUser);
    expect((await detailOf(orderId)).can?.releaseDelivery).toBe(true);
    const after = parsed(await release(orderId, 'Board approved early delivery'));
    expect(after.deliveryReleased).toBe(true);
    expect(after.deliveryRelease?.releasedByName).toBe(await displayNameOf(managementUser));
    expect((await releaseAudits(orderId))[0]!.after).toMatchObject({
      thresholdNpr: ONE_PAISA_BELOW,
      releaserRoles: ['management'],
      allowedRoles: ['management', 'founder'],
    });
  });

  it('counts an order with no advance line as released: no Release delivery, nothing to record, and a release is refused', async () => {
    const orderId = await confirmedOrder();
    expect((await detailOf(orderId)).deliveryReleased).toBe(false);

    // The same order with its advance line turned into a milestone: nothing is left for the hold to wait on.
    await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx.execute(sql`UPDATE app.billing_schedule_lines SET trigger = 'milestone'
        WHERE sales_order_id = ${orderId} AND trigger = 'advance'`),
    );

    as('founder', founderUser);
    const detail = await detailOf(orderId);
    expect(detail.deliveryReleased).toBe(true);
    expect(detail.deliveryRelease).toEqual({
      kind: 'no_advance',
      releasedAt: null,
      releasedByName: null,
      reason: null,
    });
    expect(detail.can?.releaseDelivery).toBe(false);
    expect(detail.can?.releaseDeliveryBlockedBy).toBeNull();
    expect(await refusal(release(orderId))).toMatchObject({
      status: 409,
      code: 'delivery_already_released',
    });
    expect(await releaseRows(orderId)).toHaveLength(0);

    // A cancelled order has no delivery to release, so it does not read as released either.
    await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx.execute(
        sql`UPDATE app.sales_orders SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'test' WHERE id = ${orderId}`,
      ),
    );
    const cancelled = await detailOf(orderId);
    expect(cancelled.deliveryReleased).toBe(false);
    expect(cancelled.deliveryRelease).toBeNull();
  });

  it('refuses Management at the threshold and lets the Founder release it', async () => {
    await setThreshold(AMOUNT_NPR);
    const orderId = await confirmedOrder();

    as('management', managementUser);
    expect((await detailOf(orderId)).can?.releaseDelivery).toBe(false);
    // At or below the threshold the order is Finance's (or the Founder's) to release, not Management's.
    expect(await refusal(release(orderId))).toEqual({
      status: 403,
      code: 'forbidden',
      reason: 'role_cannot_release_amount',
    });

    as('founder', founderUser);
    expect((await detailOf(orderId)).can?.releaseDelivery).toBe(true);
    expect(parsed(await release(orderId)).deliveryReleased).toBe(true);
  });

  it('never lets the order creator release it while someone else may, even as Founder, and lets another Founder release above the threshold', async () => {
    await setThreshold(ONE_PAISA_BELOW);
    const orderId = await confirmedOrder();
    // Another Founder exists, so the small-team rule (F1-Q11 a) does not apply to the creator.
    await giveRoles(founderUser, ['founder']);

    as('founder');
    expect((await detailOf(orderId)).can).toMatchObject({
      releaseDelivery: false,
      releaseDeliveryBlockedBy: 'requester',
      releaseDeliveryAllowedRoles: ['management', 'founder'],
    });
    expect(await refusal(release(orderId))).toEqual({
      status: 403,
      code: 'forbidden',
      reason: 'requester_cannot_release',
    });
    expect(await releaseRows(orderId)).toHaveLength(0);

    as('founder', founderUser);
    expect((await detailOf(orderId)).can?.releaseDelivery).toBe(true);
    expect(parsed(await release(orderId)).deliveryRelease?.kind).toBe('override');

    // The live threshold decides: the row keeps the amount and threshold it was decided with.
    expect(await releaseRows(orderId)).toEqual([
      {
        released_by_user_id: founderUser,
        order_amount_npr: AMOUNT_NPR,
        threshold_npr: ONE_PAISA_BELOW,
      },
    ]);
  });

  it('refuses a draft order, a role without the permission, and an order of another entity or tenant', async () => {
    await setThreshold(AMOUNT_NPR);
    const q = await acceptedQuotation();
    const [draft] = await db.select().from(salesOrders).where(eq(salesOrders.quotationId, q.id));
    expect(draft!.status).toBe('draft');

    as('finance', financeUser);
    expect((await detailOf(draft!.id)).can).toMatchObject({
      releaseDelivery: false,
      releaseDeliveryBlockedBy: null,
      releaseDeliveryAllowedRoles: [],
    });
    expect(await refusal(release(draft!.id))).toMatchObject({
      status: 409,
      code: 'sales_order_not_open',
    });

    const orderId = await confirmedOrder();
    as('accountant', financeUser);
    expect((await detailOf(orderId)).can).toMatchObject({
      releaseDelivery: false,
      releaseDeliveryBlockedBy: 'permission',
      releaseDeliveryAllowedRoles: [],
    });
    expect(await refusal(release(orderId))).toMatchObject({
      status: 403,
      reason: 'no_permission',
    });

    as('finance', financeUser);
    current.scope = scopeB;
    expect(await refusal(release(orderId))).toMatchObject({ status: 404, code: 'not_found' });
    // A Finance user of another tenant, in their own default entity, does not find the order.
    const tenantB = await createTenantWithEntity(appPool);
    const { userId: tenantBUser } = await createStaffUser(appPool, tenantB);
    current.scope = { tenantId: tenantB.tenantId, organizationId: tenantB.organizationId };
    as('finance', tenantBUser);
    expect(await refusal(release(orderId))).toMatchObject({ status: 404, code: 'not_found' });
    current.scope = scopeA;
    expect(await releaseRows(orderId)).toHaveLength(0);
    expect(await releaseRows(draft!.id)).toHaveLength(0);
  });

  it('reads the threshold on the transaction it runs in: detail and release work on a one-connection pool', async () => {
    await setThreshold(AMOUNT_NPR);
    const orderId = await confirmedOrder();
    // One connection, held by withTx: a threshold read that asked the pool for a second one would wait for it
    // forever under load (here: fail after the connection timeout).
    const onePool = new Pool({
      connectionString: testDb.appNoRlsUrl,
      max: 1,
      connectionTimeoutMillis: 5_000,
    });
    try {
      const oneDb = drizzle({ client: onePool });
      const tight = new SalesOrdersService(
        oneDb,
        new SettingsService(oneDb),
        new NumberingService(),
        new AuditService(oneDb),
        new LedgerService(),
        caller,
        () => NOW,
      );
      as('finance', financeUser);
      expect(SalesOrderDetailSchema.parse(await tight.detail(orderId)).can).toMatchObject({
        releaseDelivery: true,
        releaseDeliveryAllowedRoles: ['finance', 'founder'],
      });
      const after = SalesOrderDetailSchema.parse(
        await tight.releaseDelivery(orderId, { reason: 'Picked up' }, `release-${randomUUID()}`),
      );
      expect(after.deliveryReleased).toBe(true);
      expect(await releaseRows(orderId)).toHaveLength(1);
    } finally {
      await onePool.end();
    }
  });

  it('refuses a change to a release row in the database: a release is final', async () => {
    await setThreshold(AMOUNT_NPR);
    const orderId = await confirmedOrder();
    as('finance', financeUser);
    await release(orderId);
    await expect(
      ownerPool.query(
        `UPDATE app.sales_order_delivery_releases SET reason = 'edited' WHERE sales_order_id = $1`,
        [orderId],
      ),
    ).rejects.toThrow(/final/);
  });
});

// ------------------------------------------------------------------------------- small-team rule

describe('releaseDelivery: the small-team rule (F1-Q11 a)', () => {
  const SOLE_REASON = 'Nobody else here can release; the customer collects today';

  // The creator is a Founder in the database too: the command reads the caller's roles live, not from the token.
  beforeEach(async () => {
    await giveRoles(f.ownerUserId, ['founder']);
  });

  it('reads the Founder role live: a token that still says founder after a demotion to Management gets the 403', async () => {
    await setThreshold(AMOUNT_NPR);
    const orderId = await confirmedOrder();
    await resetTeam();
    await giveRoles(f.ownerUserId, ['management']);

    as('founder');
    expect(await refusal(release(orderId, SOLE_REASON))).toEqual({
      status: 403,
      code: 'forbidden',
      reason: 'requester_cannot_release',
    });
    expect(await releaseRows(orderId)).toHaveLength(0);
  });

  it('lets a Founder creator release alone with a reason, and audits it as a sole-eligible release', async () => {
    await setThreshold(AMOUNT_NPR);
    const orderId = await confirmedOrder();

    as('founder');
    expect((await detailOf(orderId)).can).toMatchObject({
      releaseDelivery: true,
      releaseDeliveryBlockedBy: null,
      releaseDeliveryAllowedRoles: ['finance', 'founder'],
      releaseSoleEligible: true,
    });
    const after = parsed(await release(orderId, `  ${SOLE_REASON}  `));
    expect(after.deliveryRelease).toMatchObject({ kind: 'override', reason: SOLE_REASON });
    expect(after.can?.releaseSoleEligible).toBe(false);

    expect(await releaseRows(orderId)).toEqual([
      {
        released_by_user_id: f.ownerUserId,
        order_amount_npr: AMOUNT_NPR,
        threshold_npr: AMOUNT_NPR,
      },
    ]);
    const audits = await anyReleaseAudits(orderId);
    expect(audits).toHaveLength(1);
    expect(audits[0]!.action).toBe('sales_order.delivery_released_sole_eligible');
    expect(audits[0]!.after).toMatchObject({
      deliveryReleased: true,
      soleEligible: true,
      reason: SOLE_REASON,
      releaserRoles: ['founder'],
      allowedRoles: ['finance', 'founder'],
    });
  });

  it('refuses a sole-eligible release without a reason and writes nothing', async () => {
    await setThreshold(AMOUNT_NPR);
    const orderId = await confirmedOrder();

    as('founder');
    for (const blank of ['', '   ']) {
      expect(await refusal(release(orderId, blank))).toEqual({
        status: 400,
        code: 'bad_request',
        reason: 'sole_eligible_reason_required',
      });
    }
    expect(await releaseRows(orderId)).toHaveLength(0);
    expect(await anyReleaseAudits(orderId)).toHaveLength(0);
    expect((await detailOf(orderId)).deliveryReleased).toBe(false);
  });

  it('keeps the 403 when a second eligible person exists: Finance at the threshold, Management above it', async () => {
    const finance = await seedOtherStaffUser(db, f);
    const management = await seedOtherStaffUser(db, f);
    await giveRoles(finance, ['finance']);
    await giveRoles(management, ['management']);

    for (const threshold of [AMOUNT_NPR, ONE_PAISA_BELOW]) {
      await setThreshold(threshold);
      const orderId = await confirmedOrder();
      as('founder');
      expect((await detailOf(orderId)).can).toMatchObject({
        releaseDelivery: false,
        releaseDeliveryBlockedBy: 'requester',
        releaseSoleEligible: false,
      });
      expect(await refusal(release(orderId, SOLE_REASON))).toEqual({
        status: 403,
        code: 'forbidden',
        reason: 'requester_cannot_release',
      });
      expect(await releaseRows(orderId)).toHaveLength(0);
      expect(await anyReleaseAudits(orderId)).toHaveLength(0);
    }
  });

  it('counts an admin-locked second person as absent', async () => {
    await setThreshold(AMOUNT_NPR);
    const finance = await seedOtherStaffUser(db, f);
    await giveRoles(finance, ['finance']);
    await lockUser(finance);
    const orderId = await confirmedOrder();

    as('founder');
    expect((await detailOf(orderId)).can?.releaseSoleEligible).toBe(true);
    expect(parsed(await release(orderId, SOLE_REASON)).deliveryReleased).toBe(true);
    expect((await anyReleaseAudits(orderId))[0]!.action).toBe(
      'sales_order.delivery_released_sole_eligible',
    );
  });

  it('counts a releaser locked out after failed sign-ins as present, but an admin-locked or deactivated one as absent', async () => {
    await setThreshold(AMOUNT_NPR);
    const timedOut = await seedOtherStaffUser(db, f);
    await giveRoles(timedOut, ['finance']);
    await lockAfterFailedSignIns(timedOut);
    const refused = await confirmedOrder();

    // The lock ends by itself, so the Founder may not act alone in the meantime.
    as('founder');
    expect((await detailOf(refused)).can).toMatchObject({
      releaseDelivery: false,
      releaseDeliveryBlockedBy: 'requester',
      releaseSoleEligible: false,
    });
    expect(await refusal(release(refused, SOLE_REASON))).toEqual({
      status: 403,
      code: 'forbidden',
      reason: 'requester_cannot_release',
    });
    expect(await releaseRows(refused)).toHaveLength(0);
    expect(await anyReleaseAudits(refused)).toHaveLength(0);

    for (const shutOut of [lockUser, deactivateUser]) {
      await resetTeam();
      await giveRoles(f.ownerUserId, ['founder']);
      const finance = await seedOtherStaffUser(db, f);
      await giveRoles(finance, ['finance']);
      await shutOut(finance);
      const orderId = await confirmedOrder();
      as('founder');
      expect((await detailOf(orderId)).can?.releaseSoleEligible).toBe(true);
      expect(parsed(await release(orderId, SOLE_REASON)).deliveryReleased).toBe(true);
      expect((await anyReleaseAudits(orderId))[0]!.action).toBe(
        'sales_order.delivery_released_sole_eligible',
      );
    }
  });

  it('never applies to a creator who is not a Founder', async () => {
    await setThreshold(AMOUNT_NPR);
    const orderId = await confirmedOrder();

    as('finance');
    expect((await detailOf(orderId)).can).toMatchObject({
      releaseDelivery: false,
      releaseDeliveryBlockedBy: 'requester',
      releaseSoleEligible: false,
    });
    expect(await refusal(release(orderId, SOLE_REASON))).toEqual({
      status: 403,
      code: 'forbidden',
      reason: 'requester_cannot_release',
    });
    expect(await releaseRows(orderId)).toHaveLength(0);
  });

  it('does not count a second person whose role may not release this amount', async () => {
    const finance = await seedOtherStaffUser(db, f);
    const management = await seedOtherStaffUser(db, f);
    // At the threshold only Management is there; above it only Finance.
    for (const [threshold, other, role] of [
      [AMOUNT_NPR, management, 'management'],
      [ONE_PAISA_BELOW, finance, 'finance'],
    ] as const) {
      await resetTeam();
      await giveRoles(f.ownerUserId, ['founder']);
      await giveRoles(other, [role]);
      await setThreshold(threshold);
      const orderId = await confirmedOrder();
      as('founder');
      expect((await detailOf(orderId)).can?.releaseSoleEligible).toBe(true);
      expect(parsed(await release(orderId, SOLE_REASON)).deliveryReleased).toBe(true);
      expect((await anyReleaseAudits(orderId))[0]!.after).toMatchObject({ soleEligible: true });
    }
  });

  it('sends releaseSoleEligible false to everyone the rule does not lift', async () => {
    await setThreshold(AMOUNT_NPR);
    const orderId = await confirmedOrder();

    // Finance who did not create it releases the usual way.
    as('finance', financeUser);
    expect((await detailOf(orderId)).can).toMatchObject({
      releaseDelivery: true,
      releaseDeliveryBlockedBy: null,
      releaseSoleEligible: false,
    });
    // No permission.
    as('accountant', financeUser);
    expect((await detailOf(orderId)).can?.releaseSoleEligible).toBe(false);
    // The Founder creator, until a second Founder joins the entity.
    as('founder');
    expect((await detailOf(orderId)).can?.releaseSoleEligible).toBe(true);
    await giveRoles(founderUser, ['founder']);
    expect((await detailOf(orderId)).can).toMatchObject({
      releaseDelivery: false,
      releaseDeliveryBlockedBy: 'requester',
      releaseSoleEligible: false,
    });
  });

  it('reads the role table once per detail load, however many distinct role sets the other members hold', async () => {
    await setThreshold(AMOUNT_NPR);
    // Three releasers with three distinct role sets: the old helper read the role table once for each.
    const sets: readonly (readonly RoleKey[])[] = [['finance'], ['finance', 'sales'], ['founder']];
    for (const roles of sets) await giveRoles(await seedOtherStaffUser(db, f), roles);
    const orderId = await confirmedOrder();

    as('founder');
    const readRows = vi.spyOn(
      RoleCache.prototype as unknown as { readRows: (...args: unknown[]) => Promise<unknown> },
      'readRows',
    );
    try {
      expect((await detailOf(orderId)).can).toMatchObject({
        releaseDeliveryBlockedBy: 'requester',
        releaseSoleEligible: false,
      });
      expect(readRows).toHaveBeenCalledTimes(1);
      // A second load reads again: nothing is kept across requests.
      await detailOf(orderId);
      expect(readRows).toHaveBeenCalledTimes(2);
    } finally {
      readRows.mockRestore();
    }
  });

  it('does not count a Finance member whose order read is narrowed to their own orders', async () => {
    await setThreshold(AMOUNT_NPR);
    const finance = await seedOtherStaffUser(db, f);
    await giveRoles(finance, ['finance']);
    const orderId = await confirmedOrder();
    const original = RoleCache.prototype.tableOn;
    const spy = vi.spyOn(RoleCache.prototype, 'tableOn').mockImplementation(function (
      this: RoleCache,
      on,
    ) {
      const table = original.call(this, on);
      return {
        grantsFor: async (tenantId, organizationId, roles, level) => {
          const grants = new Map(await table.grantsFor(tenantId, organizationId, roles, level));
          if (!roles.includes('founder') && grants.has('sales_order.read')) {
            grants.set('sales_order.read', 'own');
          }
          return grants;
        },
      };
    });
    try {
      as('founder');
      expect((await detailOf(orderId)).can).toMatchObject({
        releaseDeliveryBlockedBy: null,
        releaseSoleEligible: true,
      });
      expect(parsed(await release(orderId, SOLE_REASON)).deliveryRelease).toMatchObject({
        kind: 'override',
        reason: SOLE_REASON,
      });
    } finally {
      spy.mockRestore();
    }
  });
});
