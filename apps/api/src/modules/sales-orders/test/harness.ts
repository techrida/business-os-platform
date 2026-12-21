import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  ErrorBodySchema,
  type Permission,
  type QuotationDto,
  type RoleKey,
  type Scope,
} from '@bos/contracts';
import {
  billingScheduleLines,
  createDb,
  opportunities,
  quotationVersions,
  salesOrders,
  type DbHandle,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException, HttpException, type ArgumentsHost } from '@nestjs/common';
import { asc, eq, sql } from 'drizzle-orm';
import { vi } from 'vitest';

import { AuditService } from '../../../platform/audit/audit.service';
import type { AuthzService } from '../../../platform/authz/authz.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import type { NotifyService } from '../../../platform/notify/notify.service';
import { CurrencyEnabledService } from '../../../platform/settings/currency-enabled';
import { DELIVERY_HOLD_THRESHOLD_KEY } from '../../../platform/settings/delivery-hold';
import type { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import { ErrorBodyFilter } from '../../../platform/tenancy/error-body.filter';
import { LedgerService } from '../../ledger/ledger.service';
import { LeadLostReasonsService } from '../../leads/lost-reasons.service';
import { OpportunitiesService } from '../../opportunities/opportunities.service';
import { DraftingService } from '../../quotations/drafting/drafting.service';
import {
  GOLDEN_ISSUE_DATE,
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../../quotations/drafting/quotation.fixture';
import { QuotationOutcomeService } from '../../quotations/outcome/quotation-outcome.service';
import { RecordOutcomeService } from '../../quotations/outcome/record-outcome.service';
import { PricingService } from '../../quotations/pricing/pricing.service';
import { SalesOrdersService } from '../sales-orders.service';

export const SALES_ORDERS_NOW = new Date('2026-11-20T20:00:00Z');
export const SALES_ORDERS_DECIDED_ON = '2026-11-21';
export const GOLDEN_AMOUNT_NPR = '5045450.00';

export type QuoteLineInput = { unitPrice: string; taxCodeId: string; catalogItemId?: string };

export const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;

export async function statusOf(
  promise: Promise<unknown>,
): Promise<{ status: number; code: unknown }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      return {
        status: error.getStatus(),
        code: (error.getResponse() as { code?: unknown }).code,
      };
    }
    throw error;
  }
  throw new Error('expected the call to fail');
}

/** What the API's ErrorBodyFilter would send for `exception`: its status and the parsed ErrorBody. */
export function throughFilter(exception: HttpException) {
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
export async function refusal(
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

export function createSalesOrdersHarness(
  options: { now?: Date; withNotifyOnService?: boolean } = {},
) {
  const now = options.now ?? SALES_ORDERS_NOW;

  let testDb: TestDatabase;
  let ownerPool!: DbHandle['pool'];
  let appPool!: DbHandle['pool'];
  let db!: QuotationFixtureDb;
  let f!: QuotationFixture;
  let scopeA!: TxScope;
  let scopeB!: TxScope;
  let audit!: AuditService;
  let settings!: SettingsService;
  let drafting!: DraftingService;
  let opportunitiesService!: OpportunitiesService;
  let outcomes!: QuotationOutcomeService;
  let recorder!: RecordOutcomeService;
  let service!: SalesOrdersService;

  const current: {
    scope: TxScope;
    role: RoleKey;
    grants: Map<Permission, Scope>;
    userId?: string | undefined;
    departmentId?: string | null;
  } = {
    scope: { tenantId: '', organizationId: '' },
    role: 'sales',
    grants: grantsOf('sales'),
  };

  const callerId = () => current.userId ?? f.ownerUserId;

  const as = (role: RoleKey, userId?: string) => {
    current.role = role;
    current.grants = grantsOf(role);
    current.userId = userId;
  };

  const principalNow = (): Principal => ({
    userId: callerId(),
    zitadelUserId: `z-${callerId()}`,
    ...current.scope,
    orgKind: 'staff',
    partyId: null,
    idpOrgId: 'unused',
    roles: [current.role],
    departmentId: current.departmentId ?? null,
    status: 'active',
    grants: current.grants,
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

  async function setup() {
    testDb = await createTestDatabase();
    ownerPool = createDb(testDb.ownerUrl, { max: 2 }).pool;
    const appHandle = createDb(testDb.appNoRlsUrl, { max: 8 });
    appPool = appHandle.pool;
    db = appHandle.db as unknown as QuotationFixtureDb;

    f = await seedQuotationFixture(db);
    scopeA = { tenantId: f.tenantId, organizationId: f.entityId };
    scopeB = { tenantId: f.tenantId, organizationId: f.otherEntityId };
    current.scope = scopeA;

    audit = new AuditService(db);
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
    outcomes = new QuotationOutcomeService(
      settings,
      opportunitiesService,
      notify as unknown as NotifyService,
      audit,
      () => now,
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
      () => now,
      undefined,
      options.withNotifyOnService ? (notify as unknown as NotifyService) : undefined,
    );
  }

  async function teardown() {
    await appPool?.end();
    await ownerPool?.end();
    await testDb?.drop();
  }

  function resetCaller() {
    current.scope = scopeA;
    current.role = 'sales';
    current.grants = grantsOf('sales');
    current.userId = undefined;
    current.departmentId = null;
  }

  async function seedOpportunity(customerId: string = f.customerPartyId): Promise<string> {
    const [row] = await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx
        .insert(opportunities)
        .values({
          ...scopeA,
          number: `DEAL-${randomUUID().slice(0, 8)}`,
          name: 'Acme platform',
          customerId,
          ownerUserId: f.ownerUserId,
          stage: 'qualified',
        })
        .returning({ id: opportunities.id }),
    );
    return row!.id;
  }

  async function acceptedQuotation(
    opts: {
      lines?: readonly QuoteLineInput[] | undefined;
      catalogItemId?: string | undefined;
      beforeAccept?: ((versionId: string) => Promise<void>) | undefined;
    } = {},
  ): Promise<QuotationDto> {
    const held = {
      role: current.role,
      grants: current.grants,
      userId: current.userId,
    };
    as('sales');
    try {
      const opportunityId = await seedOpportunity();
      const inputLines = opts.lines ?? [
        {
          unitPrice: '4465000.00',
          taxCodeId: f.taxCodeVat13Id,
          ...(opts.catalogItemId === undefined ? {} : { catalogItemId: opts.catalogItemId }),
        },
      ];
      const q = await drafting.create(
        {
          supplyType: 'service',
          opportunityId,
          currency: 'NPR',
          issueDate: GOLDEN_ISSUE_DATE,
          validUntil: '2026-12-09',
          lines: inputLines.map((l, i) => ({
            description: inputLines.length === 1 ? 'Platform build' : `Platform build ${i + 1}`,
            uom: 'lot',
            quantity: '1',
            unitPrice: l.unitPrice,
            taxCodeId: l.taxCodeId,
            ...(l.catalogItemId === undefined ? {} : { catalogItemId: l.catalogItemId }),
          })),
        },
        `create-${randomUUID()}`,
      );
      const versionId = q.currentVersionId;
      await opts.beforeAccept?.(versionId);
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
          decidedOn: SALES_ORDERS_DECIDED_ON,
          evidenceKinds: ['signed_quote'],
          expectedVersion: version!.version,
        },
        `accept-${randomUUID()}`,
      );
      return q;
    } finally {
      current.role = held.role;
      current.grants = held.grants;
      current.userId = held.userId;
    }
  }

  async function confirmedOrderId(
    opts: {
      lines?: readonly QuoteLineInput[] | undefined;
      confirmAs?: RoleKey | undefined;
      quotation?: QuotationDto | undefined;
    } = {},
  ): Promise<string> {
    const q = opts.quotation ?? (await acceptedQuotation({ lines: opts.lines }));
    const held = { role: current.role, grants: current.grants, userId: current.userId };
    as(opts.confirmAs ?? 'accountant');
    try {
      const detail = await service.confirmFromQuotation(
        { quotationVersionId: q.currentVersionId, evidenceDocumentIds: [] },
        `so-${randomUUID()}`,
      );
      return detail.order.id;
    } finally {
      current.role = held.role;
      current.grants = held.grants;
      current.userId = held.userId;
    }
  }

  const orderRow = async (id: string) =>
    (await db.select().from(salesOrders).where(eq(salesOrders.id, id)))[0]!;

  const lineRows = (orderId: string) =>
    db
      .select()
      .from(billingScheduleLines)
      .where(eq(billingScheduleLines.salesOrderId, orderId))
      .orderBy(asc(billingScheduleLines.seq));

  const lineBySeq = async (orderId: string, seq: number) =>
    (await lineRows(orderId)).find((l) => l.seq === seq)!;

  async function setThreshold(value: string): Promise<void> {
    await withTx(
      db,
      scopeA,
      { kind: 'user', id: f.ownerUserId, correlationId: 'test-setup' },
      (tx) => settings.set(tx, DELIVERY_HOLD_THRESHOLD_KEY, value),
    );
  }

  async function resetTeam(): Promise<void> {
    await withTx(db, scopeA, systemActor('test'), async (tx) => {
      await tx.execute(sql`DELETE FROM app.user_roles WHERE tenant_id = ${f.tenantId}`);
      await tx.execute(
        sql`UPDATE app.users SET status = 'active', lock_reason = NULL, locked_at = NULL, locked_until = NULL
             WHERE tenant_id = ${f.tenantId} AND lock_reason IS NOT NULL`,
      );
    });
  }

  return {
    setup,
    teardown,
    get testDb() {
      return testDb;
    },
    current,
    as,
    resetCaller,
    callerId,
    principalNow,
    caller,
    authz,
    notify,
    get db() {
      return db;
    },
    get appPool() {
      return appPool;
    },
    get ownerPool() {
      return ownerPool;
    },
    get f() {
      return f;
    },
    get scopeA() {
      return scopeA;
    },
    get scopeB() {
      return scopeB;
    },
    get audit() {
      return audit;
    },
    get settings() {
      return settings;
    },
    get drafting() {
      return drafting;
    },
    get opportunitiesService() {
      return opportunitiesService;
    },
    get outcomes() {
      return outcomes;
    },
    get recorder() {
      return recorder;
    },
    get service() {
      return service;
    },
    seedOpportunity,
    acceptedQuotation,
    confirmedOrderId,
    orderRow,
    lineRows,
    lineBySeq,
    setThreshold,
    resetTeam,
  };
}
