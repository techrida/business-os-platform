// Integration tests of the contract approval round trip (P7 unit C15, tests I1 to I10, I13 and I14) on a real
// Postgres (Testcontainers, needs Docker). Real: migrations as bos_owner, queries as bos_app (0925's CHECKs, the
// contract_versions_guard trigger and the tenant RLS rule run), the contract services of C14 with the real
// ContractApprovalService as their port, the real ApprovalsService with the seed's contract_version workflow
// published through ApprovalsAdminService, the real ContractVersionSubject (so its hash re-check runs on rows read
// back from Postgres), the real AuditService and the real NotifyService (so the decided notice is rendered with the
// real link allow-list, as in the deciding transaction). Faked: the request context (a switchable caller), the user
// directory (role -> users; the users themselves are real staff users of entity A) and the outbox queue.
// Run: pnpm --filter @bos/api exec vitest run src/modules/contracts/approval/contract-approval.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
  type ApprovalRequestDto,
  type ContractClause,
  type ContractDto,
  type Permission,
  type QuotationDto,
  type RoleKey,
  type Scope,
  type TemplateBlock,
} from '@bos/contracts';
import { createStaffUser, opportunities } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException, HttpException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { asSecondPerson, SKIP_LIVE_PUBLISHER_CHECK } from '../../../../test/support/second-person';
import { AuditService } from '../../../platform/audit/audit.service';
import { AuthzService } from '../../../platform/authz/authz.service';
import { can } from '../../../platform/authz/can';
import type { Principal } from '../../../platform/authz/principal';
import type { CoreConfig } from '../../../platform/config/config';
import type { Db } from '../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../platform/db/tx';
import { NotifyService } from '../../../platform/notify/notify.service';
import { CurrencyEnabledService } from '../../../platform/settings/currency-enabled';
import type { MoneyService } from '../../../platform/settings/money.service';
import { NumberingService } from '../../../platform/settings/numbering.service';
import { SettingsService } from '../../../platform/settings/settings.service';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../../platform/tenancy/request-context';
import { ApprovalsAdminService } from '../../approvals/admin.service';
import { ApprovalsService } from '../../approvals/requests.service';
import { DocumentTemplatesService } from '../../document-templates/document-templates.service';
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
import { ContractDraftingService } from '../contract-drafting.service';
import { ContractSubmitService } from '../contract-submit.service';
import { ContractsService } from '../contracts.service';
import { InAppESign } from '../esign/in-app-esign';
import { ContractApprovalService } from './contract-approval.service';
import { RecordEditors } from '../../../platform/sod/record-editors';
import { CONTRACT_VERSION_DOCUMENT_TYPE, ContractVersionSubject } from './contract-version.subject';
import { CONTRACT_VERSION_WORKFLOW_SPEC } from '../../../../../../tools/seed-zitadel/src/workflow-specs';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const NOW = new Date('2026-11-20T20:00:00Z');
const DECIDED_ON = '2026-11-21';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let noRlsPool: Pool;
let db: QuotationFixtureDb;
let dbNoRls: Db;
let f: QuotationFixture;
let scopeA: TxScope;
let approvals: ApprovalsService;
let subject: ContractVersionSubject;
let contracts: ContractsService;
let drafting: ContractDraftingService;
let submitService: ContractSubmitService;
let quotationDrafting: DraftingService;
let recorder: RecordOutcomeService;
let opportunitiesService: OpportunitiesService;
let audit: AuditService;

/** Real staff users of entity A: S (sales, the fixture's owner), two Management users, the Founder and an admin. */
const U = { sales: '', m1: '', m2: '', founder: '', admin: '' };
/** The fake directory's role members (the engine still checks each one is active in the entity). */
const roles: Partial<Record<RoleKey, string[]>> = {};
const resetRoles = () => {
  roles.management = [U.m1, U.m2];
  roles.founder = [U.founder];
};

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
const current: { userId: string; role: RoleKey } = { userId: '', role: 'sales' };
const as = (userId: string, role: RoleKey) => {
  current.userId = userId;
  current.role = role;
};
const principalFor = (userId: string, role: RoleKey): Principal => ({
  userId,
  zitadelUserId: `z-${userId}`,
  ...scopeA,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  // act() checks the token's roles hold the step's role, so the principal carries the role too.
  roles: [role],
  departmentId: null,
  status: 'active',
  grants: grantsOf(role),
});
const principalNow = (): Principal => principalFor(current.userId, current.role);
const caller = {
  current: () => ({
    scope: scopeA,
    actor: { kind: 'user' as const, id: current.userId, correlationId: 'test-corr' },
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
const quotationNotify = {
  notifyUser: vi.fn(() => Promise.resolve()),
  notifyRole: vi.fn(() => Promise.resolve()),
  nudge: vi.fn(() => Promise.resolve()),
};
const directory = {
  userIdsWithRole: vi.fn((_s: unknown, role: RoleKey) => Promise.resolve(roles[role] ?? [])),
  resolve: vi.fn(),
  emailOf: vi.fn((userId: string) => Promise.resolve(`${userId}@example.test`)),
};

/** Runs `fn` as the HTTP request of the current caller, as the tenancy interceptor binds it. */
function run<T>(fn: () => Promise<T>): Promise<T> {
  const p = principalNow();
  return runWithRequestStore('it-correlation', () => {
    bindIdentity({
      tenantId: p.tenantId,
      organizationId: p.organizationId,
      orgKind: p.orgKind,
      partyId: p.partyId,
      idpOrgId: p.idpOrgId,
      userId: p.zitadelUserId,
      roles: p.roles,
      departmentId: p.departmentId,
      tokenExp: Math.floor(Date.now() / 1000) + 300,
    });
    bindPrincipal(p);
    return fn();
  });
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 8 });
  noRlsPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 2 });
  db = drizzle({ client: appPool });
  dbNoRls = drizzle({ client: noRlsPool });

  f = await seedQuotationFixture(db);
  scopeA = { tenantId: f.tenantId, organizationId: f.entityId };
  U.sales = f.ownerUserId;
  // Through the owner pool: users has row-level security since 0312, and this read runs outside any tenant.
  const { rows } = await ownerPool.query<{ idp_org_id: string }>(
    'SELECT idp_org_id FROM app.users WHERE id = $1',
    [f.ownerUserId],
  );
  const staff = async (...roleKeys: RoleKey[]) =>
    (
      await createStaffUser(db.$client, {
        ...scopeA,
        idpOrgId: rows[0]!.idp_org_id,
        roleKeys,
      })
    ).userId;
  U.m1 = await staff('management');
  U.m2 = await staff('management');
  U.founder = await staff('founder', 'management');
  U.admin = await staff('founder');
  resetRoles();

  audit = new AuditService(db);
  const settings = new SettingsService(db);
  // The seed's workflow, published in entity A as an admin would.
  as(U.admin, 'founder');
  const admin = new ApprovalsAdminService(dbNoRls, audit, caller, () => NOW);
  const adminPublisher = new ApprovalsAdminService(
    dbNoRls,
    audit,
    asSecondPerson(caller),
    () => NOW,
  );
  await admin.createWorkflow({
    key: 'contract_version',
    name: 'Contract approval',
    spec: CONTRACT_VERSION_WORKFLOW_SPEC,
  });
  await adminPublisher.publish('contract_version', 1, SKIP_LIVE_PUBLISHER_CHECK);

  const notify = new NotifyService(
    db,
    {
      WORKSPACE_PUBLIC_URL: 'https://app.example.test',
      PORTAL_PUBLIC_URL: 'https://portal.example.test',
    } as CoreConfig,
    directory,
    { add: vi.fn(() => Promise.resolve()) } as unknown as Queue,
  );
  approvals = new ApprovalsService(dbNoRls, audit, notify, directory, caller, () => NOW);
  subject = new ContractVersionSubject(audit, () => NOW);
  approvals.registerSubject(subject);

  quotationDrafting = new DraftingService(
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
    quotationNotify as unknown as NotifyService,
    audit,
    () => NOW,
  );
  recorder = new RecordOutcomeService(
    db,
    outcomes,
    authz as unknown as AuthzService,
    quotationNotify as unknown as NotifyService,
    caller,
  );
  const templates = new DocumentTemplatesService(
    db,
    // Only assert() is used, and it reads the bound principal: the role cache is never asked.
    new AuthzService(db, undefined as never),
    audit,
    settings,
    null,
    () => NOW,
  );
  contracts = new ContractsService(db, caller, audit, new InAppESign(audit), () => NOW);
  drafting = new ContractDraftingService(
    db,
    caller,
    audit,
    new NumberingService(),
    settings,
    templates,
    contracts,
    () => NOW,
  );
  submitService = new ContractSubmitService(
    db,
    caller,
    audit,
    contracts,
    new ContractApprovalService(approvals),
    () => NOW,
  );

  // Every SQL fixture is built here, before any service call, so a test fails only on the service under test.
  await publishedContractTemplate('fixed_price', FIXED_PRICE_BLOCKS);
  await publishedContractTemplate('nda', NDA_BLOCKS);
});

afterAll(async () => {
  await appPool?.end();
  await noRlsPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  vi.clearAllMocks();
  resetRoles();
  as(f.ownerUserId, 'sales');
});

// ---------------------------------------------------------------------------------------- helpers

const FIXED_PRICE_BLOCKS: TemplateBlock[] = [
  {
    key: 'parties',
    title: 'Parties',
    body: 'This agreement is between {{issuer.legal_name}} and {{customer.legal_name}}.',
    shown: true,
  },
  { key: 'price', title: 'Price', body: 'The contract price is {{contract.amount}}.', shown: true },
];
const NDA_BLOCKS: TemplateBlock[] = [
  {
    key: 'parties',
    title: 'Parties',
    body: 'This agreement is between {{issuer.legal_name}} and {{customer.legal_name}}.',
    shown: true,
  },
  {
    key: 'confidentiality',
    title: 'Confidentiality',
    body: 'Each party keeps the other party information confidential.',
    shown: true,
  },
];

/** A published default document_templates row of document_type 'contract', inserted as the system. */
async function publishedContractTemplate(
  contractType: string,
  blocks: readonly TemplateBlock[],
): Promise<void> {
  await withTx(db, scopeA, systemActor('test'), (tx) =>
    tx.execute(
      sql`INSERT INTO app.document_templates (tenant_id, organization_id, document_type, contract_type, name,
            status, layout, blocks, signature_block, is_default, published_at)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, 'contract', ${contractType},
                  ${`Contract ${contractType} ${randomUUID().slice(0, 6)}`}, 'published', 'banded',
                  ${JSON.stringify(blocks)}::jsonb, ${JSON.stringify(DEFAULT_TEMPLATE_SIGNATURE_BLOCK)}::jsonb,
                  true, ${NOW.toISOString()}::timestamptz)`,
    ),
  );
}

/** The status and error body of a rejected call; fails the test when it resolves. */
async function refusal(promise: Promise<unknown>): Promise<{ status: number; body: unknown }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException) {
      return { status: error.getStatus(), body: error.getResponse() };
    }
    throw error;
  }
  throw new Error('expected the call to fail');
}

async function seedOpportunity(): Promise<string> {
  const [row] = await withTx(db, scopeA, systemActor('test'), (tx) =>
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
  return row!.id;
}

/**
 * An accepted quotation with one VAT 13% line at `unitPrice` (NPR), approved by SQL, then sent and accepted by staff
 * with a signed quote through the real RecordOutcomeService (copied from contracts.integration.test.ts).
 */
async function acceptedQuotation(unitPrice: string): Promise<QuotationDto> {
  const before = { ...current };
  as(f.ownerUserId, 'sales');
  try {
    const opportunityId = await seedOpportunity();
    const q = await quotationDrafting.create(
      {
        supplyType: 'service',
        opportunityId,
        currency: 'NPR',
        issueDate: GOLDEN_ISSUE_DATE,
        validUntil: '2026-12-09',
        lines: [
          {
            description: 'Platform build',
            uom: 'lot',
            quantity: '1',
            unitPrice,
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
    const { rows } = await ownerPool.query<{ version: number }>(
      'SELECT version FROM app.quotation_versions WHERE id = $1',
      [versionId],
    );
    await run(() =>
      recorder.record(
        q.id,
        versionId,
        {
          outcome: 'accepted',
          decidedOn: DECIDED_ON,
          evidenceKinds: ['signed_quote'],
          expectedVersion: rows[0]!.version,
        },
        `accept-${randomUUID()}`,
      ),
    );
    return q;
  } finally {
    as(before.userId, before.role);
  }
}

/** A fixed-price contract (version 1 draft) of the sales owner from a new accepted quotation. */
async function fixedPriceContract(unitPrice = '500000.00'): Promise<ContractDto> {
  const q = await acceptedQuotation(unitPrice);
  return run(() =>
    drafting.create(
      {
        contractType: 'fixed_price',
        quotationVersionId: q.currentVersionId,
        title: 'Platform build contract',
        effectiveFrom: null,
        effectiveTo: null,
      },
      `contract-${randomUUID()}`,
    ),
  );
}

/** An NDA (no value, no quotation) of the sales owner. */
const ndaContract = (): Promise<ContractDto> =>
  run(() =>
    drafting.create(
      {
        contractType: 'nda',
        customerId: f.customerPartyId,
        title: 'Mutual NDA',
        effectiveFrom: null,
        effectiveTo: null,
      },
      `contract-${randomUUID()}`,
    ),
  );

const editClauses = (c: ContractDto, clauses: ContractClause[]) =>
  run(() =>
    drafting.update(
      c.id,
      c.currentVersion.id,
      { clauses, expectedVersion: c.currentVersion.version },
      `edit-${randomUUID()}`,
    ),
  );

/** The contract's clauses with the body of the first one changed. */
const oneBodyChanged = (c: ContractDto): ContractClause[] =>
  c.currentVersion.clauses.map((cl, i) =>
    i === 0 ? { ...cl, body: `${cl.body} Changed by the owner.` } : cl,
  );

const submit = (c: ContractDto) =>
  run(() =>
    submitService.submit(
      c.id,
      c.currentVersion.id,
      { expectedVersion: c.currentVersion.version },
      `submit-${randomUUID()}`,
    ),
  );

/** An edited contract of the sales owner, submitted: a pending Management request. */
async function pendingContract(
  unitPrice?: string,
): Promise<{ contract: ContractDto; requestId: string }> {
  const draft = await fixedPriceContract(unitPrice);
  const edited = await editClauses(draft, oneBodyChanged(draft));
  const submitted = await submit(edited);
  return { contract: submitted, requestId: submitted.currentVersion.approvalRequestId! };
}

interface VersionRow {
  id: string;
  status: string;
  approved_at: Date | null;
  approval_request_id: string | null;
  version: number;
}
const versionRow = async (id: string): Promise<VersionRow> =>
  (
    await ownerPool.query<VersionRow>(
      `SELECT id, status, approved_at, approval_request_id, version FROM app.contract_versions WHERE id = $1`,
      [id],
    )
  ).rows[0]!;

interface RequestRow {
  id: string;
  status: string;
  title: string;
  facts: Record<string, unknown>;
  version: number;
}
const requestsOf = async (versionId: string): Promise<RequestRow[]> =>
  (
    await ownerPool.query<RequestRow>(
      `SELECT id, status, title, facts, version FROM app.approval_requests
        WHERE document_type = $1 AND document_id = $2 ORDER BY submitted_at, id`,
      [CONTRACT_VERSION_DOCUMENT_TYPE, versionId],
    )
  ).rows;

const stepRolesOf = async (requestId: string): Promise<string[]> =>
  (
    await ownerPool.query<{ role_key: string }>(
      'SELECT role_key FROM app.approval_steps WHERE request_id = $1 ORDER BY seq',
      [requestId],
    )
  ).rows.map((r) => r.role_key);

const quotationAmountNpr = async (quotationVersionId: string): Promise<string> =>
  (
    await ownerPool.query<{ amount_npr: string }>(
      'SELECT amount_npr FROM app.quotation_versions WHERE id = $1',
      [quotationVersionId],
    )
  ).rows[0]!.amount_npr;

/** `user` (holding `role`) acts on the request's active step at its current version. */
async function act(
  user: string,
  role: RoleKey,
  requestId: string,
  action: 'approve' | 'return' | 'reject',
): Promise<ApprovalRequestDto> {
  const { rows } = await ownerPool.query<{ version: number }>(
    'SELECT version FROM app.approval_requests WHERE id = $1',
    [requestId],
  );
  as(user, role);
  try {
    return await approvals.act(
      requestId,
      {
        action,
        expectedVersion: rows[0]!.version,
        ...(action === 'approve' ? {} : { comment: `${action} for the test` }),
      },
      randomUUID(),
    );
  } finally {
    as(f.ownerUserId, 'sales');
  }
}

async function auditCount(action: string, entityId: string): Promise<number> {
  const { rows } = await ownerPool.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM audit.audit_events WHERE tenant_id = $1 AND action = $2 AND entity_id = $3`,
    [f.tenantId, action, entityId],
  );
  return Number(rows[0]!.n);
}

// ---------------------------------------------------------------------------------------- tests

describe('contract approval: submit', () => {
  it('I1 an unchanged contract from an accepted quotation is approved without a request', async () => {
    const contract = await fixedPriceContract();
    const submitted = await submit(contract);
    expect(submitted.currentVersion.status).toBe('approved');
    expect(await requestsOf(contract.currentVersion.id)).toEqual([]);
  });

  it('submitting captures the version title and both legal names', async () => {
    const draft = await fixedPriceContract();
    await submit(draft);
    const { rows } = await ownerPool.query<{
      submitted_title: string;
      submitted_customer_name: string;
      submitted_issuer_name: string;
    }>(
      'SELECT submitted_title, submitted_customer_name, submitted_issuer_name FROM app.contract_versions WHERE id = $1',
      [draft.currentVersion.id],
    );
    expect(rows[0]!.submitted_title).toBe(draft.title);
    expect(rows[0]!.submitted_customer_name).toBe(draft.customer.name);
    expect(typeof rows[0]!.submitted_issuer_name).toBe('string');
    expect(rows[0]!.submitted_issuer_name).not.toBe('');
  });

  it('a merged-value edit requires approval even after another unchanged clause save', async () => {
    const draft = await fixedPriceContract();
    const edited = await run(() =>
      drafting.update(
        draft.id,
        draft.currentVersion.id,
        {
          clauses: draft.currentVersion.clauses,
          expectedVersion: draft.currentVersion.version,
          title: 'Changed title',
          effectiveFrom: '2026-12-01',
        },
        `edit-${randomUUID()}`,
      ),
    );
    expect(edited.currentVersion.clausesEdited).toBe(true);
    const saved = await editClauses(edited, edited.currentVersion.clauses);
    expect(saved.currentVersion.clausesEdited).toBe(true);
    const submitted = await submit(saved);
    expect(submitted.currentVersion.status).toBe('pending_approval');
  });
  it('I2 an edited clause opens a Management request with the contract facts', async () => {
    const { contract, requestId } = await pendingContract();
    expect(contract.currentVersion.status).toBe('pending_approval');
    expect(contract.currentVersion.approvalRequestId).toBe(requestId);

    const [request, ...others] = await requestsOf(contract.currentVersion.id);
    expect(others).toEqual([]);
    expect(request!.status).toBe('pending');
    expect(request!.title).toBe(`Contract ${contract.number} version 1`);
    expect(request!.facts).toEqual({
      amountNpr: await quotationAmountNpr(contract.currentVersion.quotationVersionId!),
      amountKnown: true,
      clausesEdited: true,
      contractType: 'fixed_price',
      hasApprovedQuotation: true,
    });
    expect(await stepRolesOf(requestId)).toEqual(['management']);

    // The inbox context names the contract and links it only for a reader whose scope reaches it.
    const versionId = contract.currentVersion.id;
    const forManager = await subject.context(
      dbNoRls,
      scopeA,
      { documentId: versionId },
      principalFor(U.m2, 'management'),
    );
    expect(forManager).toMatchObject({
      title: `Contract ${contract.number}`,
      href: `/contracts/${contract.id}`,
    });
    expect(forManager!.fields.map((x) => x.key)).toContain('customer');
    const otherSales = await createStaffUser(db.$client, {
      ...scopeA,
      idpOrgId: (
        await ownerPool.query<{ idp_org_id: string }>(
          'SELECT idp_org_id FROM app.users WHERE id = $1',
          [U.sales],
        )
      ).rows[0]!.idp_org_id,
      roleKeys: ['sales'],
    });
    const forOtherSales = await subject.context(
      dbNoRls,
      scopeA,
      { documentId: versionId },
      principalFor(otherSales.userId, 'sales'),
    );
    expect(forOtherSales!.href).toBeNull();
  });

  it('I3 a contract above NPR 10,00,000 adds the Founder step', async () => {
    const { requestId } = await pendingContract('1500000.00');
    expect(await stepRolesOf(requestId)).toEqual(['management', 'founder']);
  });

  it('I4 an NDA has no value and routes to Management only', async () => {
    const nda = await ndaContract();
    const edited = await editClauses(nda, oneBodyChanged(nda));
    const submitted = await submit(edited);
    expect(submitted.currentVersion.status).toBe('pending_approval');
    const [request] = await requestsOf(nda.currentVersion.id);
    expect(request!.facts).toEqual({
      amountNpr: null,
      amountKnown: false,
      clausesEdited: true,
      contractType: 'nda',
      hasApprovedQuotation: false,
    });
    expect(await stepRolesOf(request!.id)).toEqual(['management']);
  });

  it('I10 a route with nobody to approve answers 422 and writes nothing', async () => {
    roles.management = [];
    const draft = await fixedPriceContract();
    const edited = await editClauses(draft, oneBodyChanged(draft));
    const r = await refusal(submit(edited));
    expect(r.status).toBe(422);
    expect(r.body).toMatchObject({ code: 'NO_ELIGIBLE_APPROVER' });
    const version = await versionRow(edited.currentVersion.id);
    expect(version.status).toBe('draft');
    expect(version.approval_request_id).toBeNull();
    expect(await requestsOf(edited.currentVersion.id)).toEqual([]);
  });
});

describe('contract approval: decisions', () => {
  it('I6 approve moves the version to approved and writes the audit', async () => {
    const { contract, requestId } = await pendingContract();
    const versionId = contract.currentVersion.id;
    const before = await versionRow(versionId);

    await act(U.m2, 'management', requestId, 'approve');

    const after = await versionRow(versionId);
    expect(after.status).toBe('approved');
    expect(after.approved_at?.getTime()).toBe(NOW.getTime());
    expect(after.version).toBe(before.version + 1);
    expect(await auditCount('contract_version.approved', versionId)).toBe(1);
  });

  it('I7 return moves it to returned and it can be submitted again', async () => {
    const { contract, requestId } = await pendingContract();
    const versionId = contract.currentVersion.id;

    await act(U.m2, 'management', requestId, 'return');

    expect((await versionRow(versionId)).status).toBe('returned');
    expect(await auditCount('contract_version.returned', versionId)).toBe(1);

    const returned = await run(() => contracts.detail(contract.id));
    const edited = await editClauses(returned, oneBodyChanged(returned));
    const again = await submit(edited);
    expect(again.currentVersion.status).toBe('pending_approval');
    const requests = await requestsOf(versionId);
    expect(requests.map((r) => r.status).sort()).toEqual(['pending', 'returned']);
  });

  it('I8 reject moves it to rejected', async () => {
    const { contract, requestId } = await pendingContract();
    await act(U.m2, 'management', requestId, 'reject');
    expect((await versionRow(contract.currentVersion.id)).status).toBe('rejected');
    expect(await auditCount('contract_version.rejected', contract.currentVersion.id)).toBe(1);
  });

  it('I9 a decision on a version that is not waiting is refused and rolls back', async () => {
    const { contract, requestId } = await pendingContract();
    await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx.execute(
        sql`UPDATE app.contract_versions SET status = 'approved', approved_at = now(), version = version + 1
             WHERE id = ${contract.currentVersion.id}`,
      ),
    );
    const r = await refusal(act(U.m2, 'management', requestId, 'approve'));
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'conflict' });
    const [request] = await requestsOf(contract.currentVersion.id);
    expect(request!.status).toBe('pending');
  });

  it('I14 the decided notice opens the contract page', async () => {
    const { contract, requestId } = await pendingContract();
    await act(U.m2, 'management', requestId, 'approve');
    expect((await versionRow(contract.currentVersion.id)).status).toBe('approved');
    const { rows } = await ownerPool.query<{ link: string }>(
      'SELECT link FROM app.notifications WHERE tenant_id = $1 AND dedupe_key = $2',
      [f.tenantId, `approval:${requestId}:decided`],
    );
    expect(rows.map((r) => r.link)).toEqual([`/contracts/${contract.id}`]);
  });
});

describe('contract approval: editors', () => {
  it('I5 the person who edited the clauses cannot approve', async () => {
    const draft = await fixedPriceContract();
    // M1 holds contract.draft in scope and edits the owner's clauses; the owner submits.
    as(U.m1, 'management');
    const edited = await editClauses(draft, oneBodyChanged(draft));
    as(f.ownerUserId, 'sales');
    const submitted = await submit(edited);
    const requestId = submitted.currentVersion.approvalRequestId!;

    const refused = await refusal(act(U.m1, 'management', requestId, 'approve'));
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ reason: 'separation_of_duties' });

    await act(U.m2, 'management', requestId, 'approve');
    const [request] = await requestsOf(draft.currentVersion.id);
    expect(request!.status).toBe('approved');
  });

  it('uses the existing sole-Founder policy for a Founder who also holds Management', async () => {
    as(U.founder, 'founder');
    const draft = await ndaContract();
    const others = await withTx(
      db,
      scopeA,
      systemActor('test'),
      async (tx) =>
        (
          await tx.execute<{ id: string }>(
            sql`UPDATE app.users SET status = 'inactive'
              WHERE tenant_id = ${scopeA.tenantId} AND id <> ${U.founder} AND status = 'active'
              RETURNING id`,
          )
        ).rows,
    );
    try {
      roles.management = [U.founder];
      const submitted = await submit(draft);
      expect(submitted.currentVersion.status).toBe('pending_approval');
      const requestId = submitted.currentVersion.approvalRequestId!;
      expect(await stepRolesOf(requestId)).toEqual(['management']);
      const { rows } = await ownerPool.query<{
        sod_user_ids: string[];
        sod_exempted_user_ids: string[];
      }>('SELECT sod_user_ids, sod_exempted_user_ids FROM app.approval_requests WHERE id = $1', [
        requestId,
      ]);
      expect(rows[0]!.sod_user_ids).toEqual([]);
      expect(rows[0]!.sod_exempted_user_ids).toEqual([U.founder]);
      await act(U.founder, 'management', requestId, 'approve');
      expect((await versionRow(draft.currentVersion.id)).status).toBe('approved');
    } finally {
      await withTx(db, scopeA, systemActor('test'), async (tx) => {
        for (const other of others) {
          await tx.execute(
            sql`UPDATE app.users SET status = 'active' WHERE tenant_id = ${scopeA.tenantId} AND id = ${other.id}`,
          );
        }
      });
      resetRoles();
      as(f.ownerUserId, 'sales');
    }
  });
  it('I13 saving clauses records the editor', async () => {
    const draft = await fixedPriceContract();
    as(U.m1, 'management');
    await editClauses(draft, oneBodyChanged(draft));
    const editors = await withTx(db, scopeA, systemActor('test'), async (tx) =>
      RecordEditors.userIds(tx, scopeA, 'contract_version', draft.currentVersion.id),
    );
    expect(editors).toContain(U.m1);
  });
});
