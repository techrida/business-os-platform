// Integration tests of the contract core (P7 unit C14, tests T1 to T20) on a real Postgres (Testcontainers, needs
// Docker). Real: migrations as bos_owner, queries as bos_app (0925's CHECKs, the contract_versions_guard trigger, the
// partial unique indexes and the tenant RLS rule run), AuditService, NumberingService, SettingsService,
// DocumentTemplatesService and the quotation services that accept a quotation (setup copied from
// sales-orders.delivery-billing.integration.test.ts). Faked: the request context (a switchable caller, bound as the
// tenancy interceptor binds it), notify, and ContractApprovalPort (records its input; or null, as before C15).
// The services are called directly; their exceptions carry the HTTP status.
// Run: pnpm --filter @bos/api exec vitest run src/modules/contracts/contracts.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_ROLE_PERMISSIONS,
  ListContractsQuerySchema,
  ReviseContractBodySchema,
  type ContractClause,
  type ContractDto,
  type Permission,
  type QuotationDto,
  type RoleKey,
  type Scope,
  type TemplateBlock,
} from '@bos/contracts';
import { createParty } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { ForbiddenException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import { AuthzService } from '../../platform/authz/authz.service';
import { can } from '../../platform/authz/can';
import type { Principal } from '../../platform/authz/principal';
import type { DbTransaction } from '../../platform/db/db.module';
import { systemActor, withTx, type Actor, type TxScope } from '../../platform/db/tx';
import type { NotifyService } from '../../platform/notify/notify.service';
import type { MoneyService } from '../../platform/settings/money.service';
import { SettingsService } from '../../platform/settings/settings.service';
import { OpportunitiesService } from '../opportunities/opportunities.service';
import { DraftingService } from '../quotations/drafting/drafting.service';
import {
  GOLDEN_ISSUE_DATE,
  seedOtherStaffUser,
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../quotations/drafting/quotation.fixture';
import { RecordOutcomeService } from '../quotations/outcome/record-outcome.service';
import type { ContractApprovalFacts, ContractApprovalPort } from './contract-approval.port';
import {
  FIXED_PRICE_BLOCKS,
  NDA_BLOCKS,
  createContractServices,
  insertContractTemplate,
  oneBodyChanged,
  refusal,
  runAsPrincipal,
  seedContractQuotation,
} from './test/harness';
import { ContractDraftingService } from './contract-drafting.service';
import { ContractSubmitService } from './contract-submit.service';
import { ContractsService } from './contracts.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const NOW = new Date('2026-11-20T20:00:00Z');
const DECIDED_ON = '2026-11-21';

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: QuotationFixtureDb;
let f: QuotationFixture;
let scopeA: TxScope;
let scopeB: TxScope;
let otherUserId: string;
let quotationDrafting: DraftingService;
let recorder: RecordOutcomeService;
let opportunitiesService: OpportunitiesService;
let contracts: ContractsService;
let drafting: ContractDraftingService;
let audit: AuditService;

/** Customer B (another customer of the tenant) and one of its contacts, for T7. */
let otherCustomerId: string;
let otherCustomerContactId: string;
/** Non-default templates for T6. */
let draftNdaTemplateId: string;
let publishedSlaTemplateId: string;

const grantsOf = (role: RoleKey) =>
  new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS[role])) as Map<Permission, Scope>;
const current: { scope: TxScope; grants: Map<Permission, Scope>; userId: string } = {
  scope: { tenantId: '', organizationId: '' },
  grants: grantsOf('management'),
  userId: '',
};
const principalNow = (): Principal => ({
  userId: current.userId,
  zitadelUserId: `z-${current.userId}`,
  ...current.scope,
  orgKind: 'staff',
  partyId: null,
  idpOrgId: 'unused',
  roles: [],
  departmentId: null,
  status: 'active',
  grants: current.grants,
});
const actorNow = (): Actor => ({ kind: 'user', id: current.userId, correlationId: 'test-corr' });
const caller = {
  current: () => ({ scope: current.scope, actor: actorNow(), principal: principalNow() }),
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

/** The fake approval opener: records each call and answers the approval request the test seeded. */
interface PortCall {
  scope: TxScope;
  actor: Actor;
  input: {
    contractId: string;
    versionId: string;
    facts: ContractApprovalFacts;
    sodUserIds: string[];
  };
}
const portCalls: PortCall[] = [];
let portAnswer = '';
const port: ContractApprovalPort = {
  open: (_tx: DbTransaction, scope, actor, input) => {
    portCalls.push({ scope, actor, input });
    return Promise.resolve({ approvalRequestId: portAnswer });
  },
};

/** Runs `fn` as the HTTP request of the current caller, as the tenancy interceptor binds it. */
const run = <T>(fn: () => Promise<T>): Promise<T> => runAsPrincipal(principalNow(), fn);

function submitter(withPort: ContractApprovalPort | null): ContractSubmitService {
  return new ContractSubmitService(db, caller, audit, contracts, withPort, () => NOW);
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 8 });
  db = drizzle({ client: appPool });

  f = await seedQuotationFixture(db);
  scopeA = { tenantId: f.tenantId, organizationId: f.entityId };
  scopeB = { tenantId: f.tenantId, organizationId: f.otherEntityId };
  current.scope = scopeA;
  current.userId = f.ownerUserId;
  // Through the owner pool: users has row-level security since 0312, and this read runs outside any tenant.
  otherUserId = await seedOtherStaffUser(drizzle({ client: ownerPool }), f);

  audit = new AuditService(db);
  const settings = new SettingsService(db);
  ({ quotationDrafting, opportunitiesService, recorder, contracts, drafting } =
    createContractServices({
      db,
      caller,
      authz: authz as unknown as AuthzService,
      audit,
      settings,
      notify: notify as unknown as NotifyService,
      money,
      now: NOW,
    }));

  // Every SQL fixture is built here, before any service call, so a test fails only on the service under test.
  await publishedContractTemplate(
    'fixed_price',
    [
      ...FIXED_PRICE_BLOCKS,
      { key: 'internal', title: 'Internal', body: 'Never shown.', shown: false },
    ],
    { isDefault: true },
  );
  await publishedContractTemplate('nda', NDA_BLOCKS, { isDefault: true });
  publishedSlaTemplateId = await publishedContractTemplate('sla', NDA_BLOCKS, {
    isDefault: false,
  });
  draftNdaTemplateId = await insertContractTemplate(db, scopeA, {
    contractType: 'nda',
    blocks: NDA_BLOCKS,
    status: 'draft',
    isDefault: false,
    now: NOW,
  });
  ({ customerId: otherCustomerId, contactId: otherCustomerContactId } =
    await seedCustomerWithContact());
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

beforeEach(() => {
  current.scope = scopeA;
  current.grants = grantsOf('management');
  current.userId = f.ownerUserId;
  portCalls.length = 0;
  notify.notifyRole.mockClear();
  notify.notifyUser.mockClear();
});

// ---------------------------------------------------------------------------------------- helpers

function publishedContractTemplate(
  contractType: string,
  blocks: readonly TemplateBlock[],
  options: { isDefault: boolean },
): Promise<string> {
  return insertContractTemplate(db, scopeA, {
    contractType,
    blocks,
    status: 'published',
    isDefault: options.isDefault,
    now: NOW,
  });
}

/** Another customer of the tenant (party plus customers row) with one contact. */
async function seedCustomerWithContact(): Promise<{ customerId: string; contactId: string }> {
  const { partyId: customerId } = await createParty(db.$client, {
    tenantId: scopeA.tenantId,
    kind: 'customer',
  });
  return withTx(db, scopeA, systemActor('test'), async (tx) => {
    await tx.execute(
      sql`UPDATE app.parties SET legal_name = 'Beta Traders Pvt. Ltd.', country = 'NP', kind = 'company',
            address_line = '2 New Road', address_city = 'Pokhara'
          WHERE tenant_id = ${scopeA.tenantId} AND id = ${customerId}`,
    );
    await tx.execute(
      sql`INSERT INTO app.customers (id, tenant_id) VALUES (${customerId}, ${scopeA.tenantId})`,
    );
    const { rows } = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.party_contacts (tenant_id, party_id, full_name, email_norm)
          VALUES (${scopeA.tenantId}, ${customerId}, 'Bina Beta', 'bina@beta.example')
          RETURNING id`,
    );
    return { customerId, contactId: rows[0]!.id };
  });
}

/** An approval request of entity A (with its workflow definition), seeded as the system: what the port answers. */
async function seedApprovalRequest(): Promise<string> {
  return withTx(db, scopeA, systemActor('test'), async (tx) => {
    const { rows: def } = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.workflow_definitions (tenant_id, organization_id, key, name, document_type)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${`wf-${randomUUID()}`}, 'Test',
                  ${`test-${randomUUID()}`})
          RETURNING id`,
    );
    const { rows: ver } = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.workflow_versions (tenant_id, organization_id, definition_id, version, spec)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${def[0]!.id}, 1, '{}')
          RETURNING id`,
    );
    const { rows: req } = await tx.execute<{ id: string }>(
      sql`INSERT INTO app.approval_requests (tenant_id, organization_id, definition_id, workflow_version_id,
            document_type, document_id, document_number, title, snapshot, snapshot_sha256, facts,
            requester_user_id, sod_user_ids, status, current_seq)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${def[0]!.id}, ${ver[0]!.id}, 'contract_version',
                  ${randomUUID()}, 'CON-TEST', 'Contract', '{}', sha256('snapshot'::bytea), '{}',
                  ${f.ownerUserId}, ${`{${f.ownerUserId}}`}::uuid[], 'pending', 1)
          RETURNING id`,
    );
    return req[0]!.id;
  });
}

/** The status and error body of a rejected call; fails the test when it resolves. */
interface PgError {
  code?: string;
  constraint?: string | undefined;
}

/** The SQLSTATE and constraint of a database error, found by walking `.cause` (as busy.ts pgErrorCode does). */
function pgError(error: unknown): PgError {
  let at: unknown = error;
  for (let depth = 0; depth < 8; depth += 1) {
    if (typeof at !== 'object' || at === null) break;
    const { code, constraint, cause } = at as {
      code?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (typeof code === 'string') {
      return { code, constraint: typeof constraint === 'string' ? constraint : undefined };
    }
    at = cause;
  }
  return {};
}

/** Runs one statement in its own system transaction (an error aborts that transaction only). */
async function sqlError(statement: ReturnType<typeof sql>): Promise<PgError> {
  try {
    await withTx(db, scopeA, systemActor('test'), (tx) => tx.execute(statement));
  } catch (error) {
    return pgError(error);
  }
  throw new Error('expected the statement to fail');
}

async function auditActions(entityId: string): Promise<string[]> {
  const { rows } = await ownerPool.query<{ action: string }>(
    `SELECT action FROM audit.audit_events WHERE tenant_id = $1 AND entity_id = $2 ORDER BY id`,
    [f.tenantId, entityId],
  );
  return rows.map((r) => r.action);
}

interface VersionRow {
  id: string;
  status: string;
  version_no: number;
  clauses: ContractClause[];
  merged_values: Record<string, string>;
  clauses_edited: boolean;
  change_reason: string | null;
  content_sha256: Buffer | null;
  approval_request_id: string | null;
  version: number;
}
const versionRow = async (id: string): Promise<VersionRow> =>
  (
    await ownerPool.query<VersionRow>(
      `SELECT id, status, version_no, clauses, merged_values, clauses_edited, change_reason, content_sha256,
              approval_request_id, version
         FROM app.contract_versions WHERE id = $1`,
      [id],
    )
  ).rows[0]!;

interface ContractRowView {
  status: string;
  current_version_id: string | null;
  terminate_reason: string | null;
  terminated_at: Date | null;
  version: number;
}
const contractRow = async (id: string): Promise<ContractRowView> =>
  (
    await ownerPool.query<ContractRowView>(
      `SELECT status, current_version_id, terminate_reason, terminated_at, version
         FROM app.contracts WHERE id = $1`,
      [id],
    )
  ).rows[0]!;

/** Runs `fn` with `role`'s grants, then puts the previous grants back. */
async function withGrants<T>(role: RoleKey, fn: () => Promise<T>): Promise<T> {
  const before = current.grants;
  current.grants = grantsOf(role);
  try {
    return await fn();
  } finally {
    current.grants = before;
  }
}

function quotationAt(stage: 'approved' | 'accepted'): Promise<QuotationDto> {
  return withGrants('sales', () =>
    seedContractQuotation({
      db,
      ownerPool,
      scope: scopeA,
      fixture: f,
      quotationDrafting,
      opportunitiesService,
      recorder,
      run,
      stage,
      unitPrice: '4465000.00',
      issueDate: GOLDEN_ISSUE_DATE,
      decidedOn: DECIDED_ON,
    }),
  );
}

const acceptedQuotation = () => quotationAt('accepted');

const createFixedPrice = (quotationVersionId: string): Promise<ContractDto> =>
  run(() =>
    drafting.create(
      {
        contractType: 'fixed_price',
        quotationVersionId,
        title: 'Platform build contract',
        effectiveFrom: null,
        effectiveTo: null,
      },
      `contract-${randomUUID()}`,
    ),
  );

const createNda = (over: { templateId?: string; contactId?: string; customerId?: string } = {}) =>
  run(() =>
    drafting.create(
      {
        contractType: 'nda',
        customerId: over.customerId ?? f.customerPartyId,
        title: 'Mutual NDA',
        effectiveFrom: null,
        effectiveTo: null,
        ...(over.templateId === undefined ? {} : { templateId: over.templateId }),
        ...(over.contactId === undefined ? {} : { contactId: over.contactId }),
      },
      `contract-${randomUUID()}`,
    ),
  );

/** A fixed-price contract (version 1 draft) from a new accepted quotation. */
async function fixedPriceContract(): Promise<{ q: QuotationDto; contract: ContractDto }> {
  const q = await acceptedQuotation();
  return { q, contract: await createFixedPrice(q.currentVersionId) };
}

const detail = (id: string) => run(() => contracts.detail(id));

const editClauses = (c: ContractDto, clauses: ContractClause[]) =>
  run(() =>
    drafting.update(
      c.id,
      c.currentVersion.id,
      { clauses, expectedVersion: c.currentVersion.version },
      `edit-${randomUUID()}`,
    ),
  );

const submit = (c: ContractDto, withPort: ContractApprovalPort | null = port) =>
  run(() =>
    submitter(withPort).submit(
      c.id,
      c.currentVersion.id,
      { expectedVersion: c.currentVersion.version },
      `submit-${randomUUID()}`,
    ),
  );

const discard = (c: ContractDto) =>
  run(() =>
    drafting.discard(
      c.id,
      c.currentVersion.id,
      { expectedVersion: c.currentVersion.version },
      `discard-${randomUUID()}`,
    ),
  );

const revise = (c: ContractDto, reason: string) =>
  run(() =>
    drafting.revise(c.id, { reason, expectedVersion: c.version }, `revise-${randomUUID()}`),
  );

/** A contract approved at once: unchanged and from an accepted quotation. */
async function approvedContract(): Promise<ContractDto> {
  const { contract } = await fixedPriceContract();
  return submit(contract);
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------------------------------------------------------------------------------------- tests

describe('create', () => {
  it('T1 creates a fixed-price contract from an accepted version and copies its values', async () => {
    const q = await acceptedQuotation();
    const contract = await createFixedPrice(q.currentVersionId);

    expect(contract.number).toMatch(/^CON-\d{4}\/\d{2}-\d+$/);
    expect(contract.contractType).toBe('fixed_price');
    expect(contract.status).toBe('draft');
    expect(contract.quotation).toEqual({ id: q.id, number: q.number });
    expect(contract.customer.id).toBe(f.customerPartyId);
    expect(contract.currentVersion).toMatchObject({ versionNo: 1, status: 'draft' });

    const { rows } = await ownerPool.query<{ total: string; amount_npr: string; currency: string }>(
      'SELECT total, amount_npr, currency FROM app.quotation_versions WHERE id = $1',
      [q.currentVersionId],
    );
    const qv = rows[0]!;
    expect(contract.currentVersion.amount).toBe(qv.total);
    expect(contract.currentVersion.amountNpr).toBe(qv.amount_npr);
    expect(contract.currentVersion.currency).toBe(qv.currency);

    const version = await versionRow(contract.currentVersion.id);
    expect(version.merged_values['quotation.number']).toMatch(
      new RegExp(`^${escapeRegExp(q.number)}`),
    );
    expect(version.merged_values['contract.number']).toBe(contract.number);
    expect(await auditActions(contract.id)).toContain('contract.created');
  });

  it('T2 refuses a quotation version that is not accepted', async () => {
    const q = await quotationAt('approved');
    const r = await refusal(createFixedPrice(q.currentVersionId));
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'quotation_not_accepted' });
  });

  it('T3 refuses a second live contract for one quotation', async () => {
    const { q, contract } = await fixedPriceContract();
    const second = await refusal(createFixedPrice(q.currentVersionId));
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ code: 'contract_exists_for_quotation' });

    await discard(contract);
    const again = await createFixedPrice(q.currentVersionId);
    expect(again.id).not.toBe(contract.id);
    expect(again.status).toBe('draft');
  });

  it('T4 the database refuses a second live contract', async () => {
    const { q } = await fixedPriceContract();
    const seq = 90000 + Math.floor(Math.random() * 9000);
    const error = await sqlError(
      sql`INSERT INTO app.contracts (tenant_id, organization_id, number, seq, fiscal_year, contract_type,
            customer_party_id, quotation_id, title, owner_user_id, created_by)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${`CON-2083/84-${seq}`}, ${seq}, '2083/84',
                  'fixed_price', ${f.customerPartyId}, ${q.id}, 'Second contract', ${f.ownerUserId},
                  ${f.ownerUserId})`,
    );
    expect(error).toEqual({ code: '23505', constraint: 'contracts_one_live_per_quotation_idx' });
  });

  it('T5 creates an NDA from a customer and its default template', async () => {
    const contract = await createNda();
    expect(contract.contractType).toBe('nda');
    expect(contract.customer.id).toBe(f.customerPartyId);
    expect(contract.quotation).toBeNull();
    expect(contract.currentVersion).toMatchObject({
      versionNo: 1,
      status: 'draft',
      quotationVersionId: null,
      amount: null,
      amountNpr: null,
      currency: null,
    });
    expect(contract.currentVersion.clauses.map((c) => c.key)).toEqual([
      'parties',
      'confidentiality',
    ]);
  });

  it('T6 refuses a draft template and a template of another type', async () => {
    const draft = await refusal(createNda({ templateId: draftNdaTemplateId }));
    expect(draft.status).toBe(400);
    expect(draft.body).toMatchObject({ code: 'template_not_published' });

    const otherType = await refusal(createNda({ templateId: publishedSlaTemplateId }));
    expect(otherType.status).toBe(400);
    expect(otherType.body).toMatchObject({ code: 'template_type_mismatch' });

    // No default partnership template exists in this entity.
    const noDefault = await refusal(
      run(() =>
        drafting.create(
          {
            contractType: 'partnership',
            customerId: f.customerPartyId,
            title: 'Partnership',
            effectiveFrom: null,
            effectiveTo: null,
          },
          `contract-${randomUUID()}`,
        ),
      ),
    );
    expect(noDefault.status).toBe(400);
    expect(noDefault.body).toMatchObject({ code: 'template_not_published' });
  });

  it('T7 a contact of another customer is 404', async () => {
    const r = await refusal(createNda({ contactId: otherCustomerContactId }));
    expect(r.status).toBe(404);
    // The same contact is accepted for its own customer.
    const own = await createNda({ customerId: otherCustomerId, contactId: otherCustomerContactId });
    expect(own.contact?.id).toBe(otherCustomerContactId);
  });
});

describe('edit and freeze', () => {
  it('T8 edits the clauses of a draft and marks them edited', async () => {
    const { contract } = await fixedPriceContract();
    const generated = contract.currentVersion.clauses;

    const edited = await editClauses(contract, oneBodyChanged(contract));
    expect(edited.currentVersion.clausesEdited).toBe(true);
    expect(edited.currentVersion.clauses[0]!.body).toMatch(/Changed by the owner\.$/);

    const back = await editClauses(edited, generated);
    expect(back.currentVersion.clausesEdited).toBe(false);
    expect(back.currentVersion.clauses).toEqual(generated);

    expect(await auditActions(contract.currentVersion.id)).toContain('contract_version.edited');
  });

  it('T9 refuses an unknown merge field and fills a known one', async () => {
    const { contract } = await fixedPriceContract();
    const unknown = await refusal(
      editClauses(contract, [{ key: 'extra', title: 'Extra', body: 'Hello {{nope}}' }]),
    );
    expect(unknown.status).toBe(400);
    expect(unknown.body).toMatchObject({
      code: 'unknown_merge_field',
      details: { fields: 'nope' },
    });

    const filled = await editClauses(contract, [
      { key: 'extra', title: 'Extra', body: 'Contract {{contract.number}}' },
    ]);
    expect(filled.currentVersion.clauses).toEqual([
      { key: 'extra', title: 'Extra', body: `Contract ${contract.number}` },
    ]);
  });

  it('T10 the database refuses a content change after submit', async () => {
    const approved = await approvedContract();
    const versionId = approved.currentVersion.id;

    const error = await sqlError(
      sql`UPDATE app.contract_versions SET clauses = '[]'::jsonb WHERE id = ${versionId}`,
    );
    expect(error).toEqual({ code: '23514', constraint: 'contract_versions_frozen_check' });

    await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx.execute(
        sql`UPDATE app.contract_versions SET render_state = 'failed' WHERE id = ${versionId}`,
      ),
    );
    const { rows } = await ownerPool.query<{ render_state: string }>(
      'SELECT render_state FROM app.contract_versions WHERE id = $1',
      [versionId],
    );
    expect(rows[0]!.render_state).toBe('failed');
  });

  it('T11 the database refuses a version created as approved and the delete of a submitted one', async () => {
    const approved = await approvedContract();
    const { rows } = await ownerPool.query<{ template_id: string; template_snapshot: unknown }>(
      'SELECT template_id, template_snapshot FROM app.contract_versions WHERE id = $1',
      [approved.currentVersion.id],
    );
    const head = rows[0]!;

    const insert = await sqlError(
      sql`INSERT INTO app.contract_versions (tenant_id, organization_id, contract_id, version_no, status,
            template_id, template_snapshot, created_by)
          VALUES (${scopeA.tenantId}, ${scopeA.organizationId}, ${approved.id}, 99, 'approved',
                  ${head.template_id}, ${JSON.stringify(head.template_snapshot)}::jsonb, ${f.ownerUserId})`,
    );
    expect(insert).toEqual({ code: '23514', constraint: 'contract_versions_insert_draft_check' });

    const deletion = await sqlError(
      sql`DELETE FROM app.contract_versions WHERE id = ${approved.currentVersion.id}`,
    );
    expect(deletion).toEqual({ code: '23514', constraint: 'contract_versions_frozen_check' });
  });

  it('the database refuses moving a decided version back to an editable status', async () => {
    const approved = await approvedContract();
    const versionId = approved.currentVersion.id;

    // pending_approval too: from there a return would make the decided clauses editable again.
    for (const status of ['draft', 'returned', 'pending_approval']) {
      const error = await sqlError(
        sql`UPDATE app.contract_versions SET status = ${status} WHERE id = ${versionId}`,
      );
      expect(error).toEqual({ code: '23514', constraint: 'contract_versions_frozen_check' });
    }
  });
});

describe('submit', () => {
  it('T12 an unchanged contract from an accepted quotation is approved at once', async () => {
    const { contract } = await fixedPriceContract();
    const submitted = await submit(contract);

    expect(submitted.currentVersion.status).toBe('approved');
    expect(submitted.currentVersion.approvedAt).not.toBeNull();
    expect(submitted.currentVersion.submittedAt).not.toBeNull();
    const version = await versionRow(contract.currentVersion.id);
    expect(version.content_sha256).toBeInstanceOf(Buffer);
    expect(version.content_sha256!.length).toBe(32);
    expect(portCalls).toHaveLength(0);
  });

  it('T13 an edited contract opens an approval through the port', async () => {
    const { contract } = await fixedPriceContract();
    const edited = await editClauses(contract, oneBodyChanged(contract));
    portAnswer = await seedApprovalRequest();

    // Submitted by another manager, so the separation-of-duties list must name both people.
    current.userId = otherUserId;
    const submitted = await submit(edited);

    expect(submitted.currentVersion.status).toBe('pending_approval');
    expect(submitted.currentVersion.approvalRequestId).toBe(portAnswer);
    expect(portCalls).toHaveLength(1);
    const call = portCalls[0]!;
    expect(call.input.contractId).toBe(contract.id);
    expect(call.input.versionId).toBe(contract.currentVersion.id);
    expect(call.input.facts).toEqual({
      clausesEdited: true,
      hasApprovedQuotation: true,
      contractType: 'fixed_price',
      amountNpr: contract.currentVersion.amountNpr,
    });
    expect(call.input.sodUserIds).toEqual(expect.arrayContaining([f.ownerUserId, otherUserId]));
    expect(new Set(call.input.sodUserIds).size).toBe(call.input.sodUserIds.length);
  });

  it('T14 an NDA always needs approval', async () => {
    const nda = await createNda();
    portAnswer = await seedApprovalRequest();
    const submitted = await submit(nda);

    expect(submitted.currentVersion.status).toBe('pending_approval');
    expect(submitted.currentVersion.approvalRequestId).toBe(portAnswer);
    expect(portCalls).toHaveLength(1);
    expect(portCalls[0]!.input.facts).toMatchObject({
      hasApprovedQuotation: false,
      clausesEdited: false,
      contractType: 'nda',
    });
  });

  it('T15 without the approval port an edited contract answers contract_route_missing', async () => {
    const { contract } = await fixedPriceContract();
    const edited = await editClauses(contract, oneBodyChanged(contract));
    const r = await refusal(submit(edited, null));
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'contract_route_missing' });

    const version = await versionRow(contract.currentVersion.id);
    expect(version.status).toBe('draft');
    expect(version.content_sha256).toBeNull();
    expect(version.version).toBe(edited.currentVersion.version);
  });
});

describe('discard, revise, terminate', () => {
  it('T16 discarding the first draft cancels the contract', async () => {
    const { contract } = await fixedPriceContract();
    const discarded = await discard(contract);

    expect(discarded.status).toBe('cancelled');
    expect(discarded.currentVersion.status).toBe('discarded');
    expect((await contractRow(contract.id)).status).toBe('cancelled');
    expect((await versionRow(contract.currentVersion.id)).status).toBe('discarded');
    expect(await auditActions(contract.currentVersion.id)).toContain('contract_version.discarded');
    expect(await auditActions(contract.id)).toContain('contract.cancelled');
  });

  it('T17 revise keeps the old version and needs a reason', async () => {
    const approved = await approvedContract();
    const oldId = approved.currentVersion.id;
    const before = await versionRow(oldId);

    const revised = await revise(approved, 'Scope changed');

    const old = await versionRow(oldId);
    expect(old.status).toBe('superseded');
    expect(old.clauses).toEqual(before.clauses);
    expect(old.merged_values).toEqual(before.merged_values);
    expect(old.content_sha256).toEqual(before.content_sha256);

    expect(revised.currentVersion.id).not.toBe(oldId);
    expect(revised.currentVersion).toMatchObject({
      versionNo: 2,
      status: 'draft',
      changeReason: 'Scope changed',
      amount: approved.currentVersion.amount,
      amountNpr: approved.currentVersion.amountNpr,
      currency: approved.currentVersion.currency,
    });
    expect(revised.currentVersion.clauses).toEqual(approved.currentVersion.clauses);
    expect((await contractRow(approved.id)).current_version_id).toBe(revised.currentVersion.id);
    expect((await versionRow(revised.currentVersion.id)).merged_values).toEqual(
      before.merged_values,
    );
    expect(revised.versions.map((v) => v.versionNo).sort()).toEqual([1, 2]);

    // An empty reason is refused by the route's body schema (400).
    expect(
      ReviseContractBodySchema.safeParse({ reason: '   ', expectedVersion: revised.version })
        .success,
    ).toBe(false);
  });

  it('T18 revise is refused while a version is live', async () => {
    const { contract } = await fixedPriceContract();
    const live = await refusal(revise(contract, 'Too early'));
    expect(live.status).toBe(409);
    expect(live.body).toMatchObject({ code: 'contract_version_live' });

    const cancelled = await discard(contract);
    const notRevisable = await refusal(revise(cancelled, 'After cancel'));
    expect(notRevisable.status).toBe(409);
    expect(notRevisable.body).toMatchObject({ code: 'contract_not_revisable' });
  });

  it('T19 terminate needs an active contract and a reason', async () => {
    const { contract } = await fixedPriceContract();
    const terminate = (expectedVersion: number) =>
      run(() =>
        contracts.terminate(
          contract.id,
          { reason: 'Customer closed the project', expectedVersion },
          `terminate-${randomUUID()}`,
        ),
      );

    const draft = await refusal(terminate(contract.version));
    expect(draft.status).toBe(409);
    expect(draft.body).toMatchObject({ code: 'contract_not_active' });

    await withTx(db, scopeA, systemActor('test'), (tx) =>
      tx.execute(sql`UPDATE app.contracts SET status = 'active' WHERE id = ${contract.id}`),
    );
    const terminated = await terminate((await contractRow(contract.id)).version);

    expect(terminated.status).toBe('terminated');
    expect(terminated.terminateReason).toBe('Customer closed the project');
    expect(terminated.terminatedAt).not.toBeNull();
    const row = await contractRow(contract.id);
    expect(row.status).toBe('terminated');
    expect(row.terminate_reason).toBe('Customer closed the project');
    expect(await auditActions(contract.id)).toContain('contract.terminated');
  });
});

describe('scope', () => {
  it('T20 out of entity and out of scope answer 404', async () => {
    const { contract } = await fixedPriceContract();
    const listed = async () =>
      (
        await run(() => contracts.list(ListContractsQuerySchema.parse({ q: contract.number })))
      ).rows.map((r) => r.id);

    // Entity B of the same tenant.
    current.scope = scopeB;
    const otherEntity = await refusal(detail(contract.id));
    expect(otherEntity.status).toBe(404);
    expect(await listed()).not.toContain(contract.id);

    // `sales` holds contract.read with own scope: another owner neither reads nor lists it.
    current.scope = scopeA;
    current.grants = grantsOf('sales');
    current.userId = otherUserId;
    const otherOwner = await refusal(detail(contract.id));
    expect(otherOwner.status).toBe(404);
    expect(await listed()).not.toContain(contract.id);

    // The owner does.
    current.userId = f.ownerUserId;
    expect((await detail(contract.id)).id).toBe(contract.id);
    expect(await listed()).toContain(contract.id);
  });

  it("a blank contract for a customer outside the caller's customer scope is 404", async () => {
    // customer.read on own customers only: the fixture customer has no owner, so it is out of reach.
    current.grants = new Map(grantsOf('management'));
    current.grants.set('customer.read', 'own');
    try {
      const refused = await refusal(createNda());
      expect(refused.status).toBe(404);
    } finally {
      current.grants = grantsOf('management');
    }
  });
});
