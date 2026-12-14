// Integration tests of the template library (unit C11) on a real Postgres (Testcontainers, needs Docker): the
// service's create, update, publish, default, retire and discard rules, who sees drafts, entity isolation, the
// database freeze, the snapshot reads, the drafting check and the preview. Real: migrations as bos_owner, queries as
// bos_app (every CHECK, trigger and RLS policy of 0865 runs), AuditService, SettingsService and DraftingService.
// Faked: the request (a bound principal, as the tenancy interceptor binds it) and the PDF service. The service is
// called directly; its exceptions carry the HTTP status.
// Run: pnpm --filter @bos/api exec vitest run src/modules/document-templates/document-templates.service.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  type CreateDocumentTemplateBody,
  DEFAULT_QUOTATION_TEMPLATE_BLOCKS,
  DEFAULT_ROLE_PERMISSIONS,
  DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
  type DocumentTemplateDto,
  type Permission,
  type Scope,
} from '@bos/contracts';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { HttpException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import { AuthzService } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { CurrencyEnabledService } from '../../platform/settings/currency-enabled';
import type { MoneyService } from '../../platform/settings/money.service';
import { NumberingService } from '../../platform/settings/numbering.service';
import { SettingsService } from '../../platform/settings/settings.service';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../platform/tenancy/request-context';
import { DraftingService } from '../quotations/drafting/drafting.service';
import {
  goldenCreateBody,
  seedQuotationFixture,
  type QuotationFixture,
  type QuotationFixtureDb,
} from '../quotations/drafting/quotation.fixture';
import { PricingService } from '../quotations/pricing/pricing.service';
import { DocumentTemplatesService } from './document-templates.service';
import type { TemplatePdf } from './template-preview';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

const NOW = new Date('2026-11-19T06:00:00.000Z');

let testDb: TestDatabase;
let ownerPool: Pool;
let appPool: Pool;
let db: QuotationFixtureDb;
let f: QuotationFixture;
let scopeA: TxScope;
let scopeB: TxScope;
let audit: AuditService;
let settings: SettingsService;

type Grants = Map<Permission, Scope>;
const MANAGER: Grants = new Map([
  ['templates.manage', 'all'],
  ['contract.sign', 'all'],
]);
const SALES = new Map(Object.entries(DEFAULT_ROLE_PERMISSIONS.sales)) as Grants;

function principalOf(
  scope: TxScope,
  grants: Grants,
  orgKind: Principal['orgKind'] = 'staff',
): Principal {
  return {
    userId: f.ownerUserId,
    zitadelUserId: `z-${f.ownerUserId}`,
    ...scope,
    orgKind,
    partyId: orgKind === 'staff' ? null : f.customerPartyId,
    idpOrgId: randomUUID(),
    roles: [],
    departmentId: null,
    status: 'active',
    grants,
  };
}

/** Runs `fn` as the HTTP request of `p`, as the tenancy interceptor binds it. */
function as<T>(p: Principal, fn: () => Promise<T>): Promise<T> {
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

const pdf = { htmlToPdf: vi.fn<TemplatePdf['htmlToPdf']>() };

function makeService(withPdf: TemplatePdf | null = pdf): DocumentTemplatesService {
  return new DocumentTemplatesService(
    db,
    // Only assert() is used, and it reads the bound principal: the role cache is never asked.
    new AuthzService(db, undefined as never),
    audit,
    settings,
    withPdf,
    () => NOW,
  );
}

/** Calls the service as the manager (or `p`) of entity A. */
function run<T>(fn: (s: DocumentTemplatesService) => Promise<T>, p?: Principal): Promise<T> {
  return as(p ?? principalOf(scopeA, MANAGER), () => fn(makeService()));
}

const body = (over: Partial<CreateDocumentTemplateBody> = {}): CreateDocumentTemplateBody => ({
  documentType: 'quotation',
  contractType: null,
  name: `Template ${randomUUID().slice(0, 6)}`,
  layout: 'banded',
  blocks: DEFAULT_QUOTATION_TEMPLATE_BLOCKS.map((b) => ({ ...b })),
  signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
  ...over,
});

const create = (over: Partial<CreateDocumentTemplateBody> = {}) => run((s) => s.create(body(over)));
const publish = (t: DocumentTemplateDto) =>
  run((s) => s.publish(t.id, { expectedVersion: t.version }));
const published = async (over: Partial<CreateDocumentTemplateBody> = {}) =>
  publish(await create(over));

/** The status and error body of a rejected call; fails the test when it resolves. */
async function refusal(promise: Promise<unknown>): Promise<{ status: number; body: unknown }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpException)
      return { status: error.getStatus(), body: error.getResponse() };
    throw error;
  }
  throw new Error('expected the call to fail');
}

async function auditActions(entityId: string): Promise<string[]> {
  const { rows } = await ownerPool.query<{ action: string }>(
    `SELECT action FROM audit.audit_events WHERE tenant_id = $1 AND entity_id = $2 ORDER BY id`,
    [f.tenantId, entityId],
  );
  return rows.map((r) => r.action);
}

const rowCount = async (id: string) =>
  (await ownerPool.query('SELECT 1 FROM app.document_templates WHERE id = $1', [id])).rowCount;

beforeAll(async () => {
  testDb = await createTestDatabase();
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 2 });
  appPool = new Pool({ connectionString: testDb.appUrl, max: 8 });
  db = drizzle({ client: appPool });
  f = await seedQuotationFixture(db);
  scopeA = { tenantId: f.tenantId, organizationId: f.entityId };
  scopeB = { tenantId: f.tenantId, organizationId: f.otherEntityId };
  audit = new AuditService(db);
  settings = new SettingsService(db);
});

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('DocumentTemplatesService', () => {
  it('creates a draft and audits it', async () => {
    const t = await create();
    expect(t).toMatchObject({
      status: 'draft',
      version: 1,
      isDefault: false,
      publishedAt: null,
      documentType: 'quotation',
      contractType: null,
    });
    expect(await auditActions(t.id)).toContain('document_template.created');
  });

  it('W1 confirms wording on a published contract template once', async () => {
    const contractBlocks = [
      { key: 'parties', title: 'Parties', body: '{{customer.legal_name}}', shown: true },
    ];
    const template = await published({
      documentType: 'contract',
      contractType: 'nda',
      blocks: contractBlocks,
    });
    const confirmed = await run((service) =>
      service.confirmWording(template.id, { expectedVersion: template.version }),
    );
    expect(typeof confirmed.wordingConfirmedAt).toBe('string');
    expect(typeof confirmed.wordingConfirmedByName).toBe('string');
    expect(confirmed.version).toBe(3);
    const again = await run((service) =>
      service.confirmWording(template.id, { expectedVersion: confirmed.version }),
    );
    expect(again.wordingConfirmedAt).toBe(confirmed.wordingConfirmedAt);
    expect(
      (await auditActions(template.id)).filter(
        (action) => action === 'document_template.wording_confirmed',
      ),
    ).toHaveLength(1);
  });

  it('W2 refuses wording confirmation for a draft or a quotation template', async () => {
    const draft = await create({
      documentType: 'contract',
      contractType: 'nda',
      blocks: [{ key: 'parties', title: 'Parties', body: '{{customer.legal_name}}', shown: true }],
    });
    expect(
      await refusal(
        run((service) => service.confirmWording(draft.id, { expectedVersion: draft.version })),
      ),
    ).toMatchObject({ status: 409, body: { code: 'template_not_published' } });

    const quotation = await published();
    expect(
      await refusal(
        run((service) =>
          service.confirmWording(quotation.id, { expectedVersion: quotation.version }),
        ),
      ),
    ).toMatchObject({ status: 400, body: { code: 'not_a_contract_template' } });
  });

  it('refuses an unknown merge field with the field names', async () => {
    const name = `Unknown ${randomUUID()}`;
    const blocks = [
      { key: 'intro', title: '', body: 'Margin {{quotation.margin}}', shown: true },
      { key: 'scope', title: 'Scope', body: '{{foo}} and {{quotation.margin}}', shown: true },
    ];
    const r = await refusal(create({ name, blocks }));
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({
      code: 'unknown_merge_field',
      details: { fields: 'quotation.margin,foo' },
    });
    const { rowCount: rows } = await ownerPool.query(
      'SELECT 1 FROM app.document_templates WHERE name = $1',
      [name],
    );
    expect(rows).toBe(0);
  });

  it('refuses an unknown block key and a body on a fixed block for a quotation', async () => {
    const cover = await refusal(
      create({ blocks: [{ key: 'cover', title: 'Cover', body: '', shown: true }] }),
    );
    expect(cover.status).toBe(400);
    const totals = await refusal(
      create({ blocks: [{ key: 'totals', title: 'Totals', body: 'x', shown: true }] }),
    );
    expect(totals.status).toBe(400);
  });

  it('a published template is frozen, in the API and in the database', async () => {
    const t = await published();
    const patch = await refusal(
      run((s) =>
        s.update(t.id, {
          name: 'Renamed',
          layout: t.layout,
          blocks: t.blocks,
          signatureBlock: t.signatureBlock,
          expectedVersion: t.version,
        }),
      ),
    );
    expect(patch).toMatchObject({ status: 409, body: { code: 'template_not_draft' } });
    const asSystem = (statement: ReturnType<typeof sql>) =>
      withTx(db, scopeA, systemActor('test'), (tx) => tx.execute(statement));
    await expect(
      asSystem(sql`UPDATE app.document_templates SET name = 'X' WHERE id = ${t.id}`),
    ).rejects.toMatchObject({ cause: { constraint: 'document_templates_frozen_check' } });
    await expect(
      asSystem(sql`DELETE FROM app.document_templates WHERE id = ${t.id}`),
    ).rejects.toMatchObject({ cause: { constraint: 'document_templates_frozen_check' } });
  });

  it('publish, set default, retire', async () => {
    const a = await published();
    const aDefault = await run((s) => s.setDefault(a.id, { expectedVersion: a.version }));
    expect(aDefault.isDefault).toBe(true);
    const b = await published();
    const bDefault = await run((s) => s.setDefault(b.id, { expectedVersion: b.version }));
    expect(bDefault.isDefault).toBe(true);
    const aNow = await run((s) => s.get(a.id));
    expect(aNow.isDefault).toBe(false);
    const { rows } = await ownerPool.query<{ before: { defaultId: string | null } }>(
      `SELECT before FROM audit.audit_events
        WHERE tenant_id = $1 AND entity_id = $2 AND action = 'document_template.default_set'`,
      [f.tenantId, b.id],
    );
    expect(rows.map((r) => r.before)).toEqual([{ defaultId: a.id }]);

    const retireB = await refusal(
      run((s) => s.retire(b.id, { expectedVersion: bDefault.version })),
    );
    expect(retireB).toMatchObject({ status: 409, body: { code: 'template_is_default' } });
    const retiredA = await run((s) => s.retire(a.id, { expectedVersion: aNow.version }));
    expect(retiredA.status).toBe('retired');
    expect(retiredA.retiredAt).toBe(NOW.toISOString());

    const draft = await create();
    const setDraft = await refusal(run((s) => s.setDefault(draft.id, { expectedVersion: 1 })));
    expect(setDraft).toMatchObject({ status: 409, body: { code: 'template_not_published' } });
    const again = await refusal(publish(bDefault));
    expect(again).toMatchObject({ status: 409, body: { code: 'template_not_draft' } });
  });

  it('discards only a draft', async () => {
    const draft = await create();
    await run((s) => s.discard(draft.id, { expectedVersion: draft.version }));
    expect(await rowCount(draft.id)).toBe(0);
    expect(await auditActions(draft.id)).toContain('document_template.discarded');
    const t = await published();
    const r = await refusal(run((s) => s.discard(t.id, { expectedVersion: t.version })));
    expect(r).toMatchObject({ status: 409, body: { code: 'template_not_draft' } });
    expect(await rowCount(t.id)).toBe(1);
  });

  it('shows drafts only to template managers, and nothing to the portal', async () => {
    const draft = await create();
    const t = await published();
    const sales = principalOf(scopeA, SALES);
    const listed = await run((s) => s.list({}), sales);
    expect(listed.map((x) => x.id)).toContain(t.id);
    expect(listed.map((x) => x.id)).not.toContain(draft.id);
    expect(listed.every((x) => x.status !== 'draft')).toBe(true);
    expect((await refusal(run((s) => s.get(draft.id), sales))).status).toBe(404);
    expect((await run((s) => s.list({}))).map((x) => x.id)).toContain(draft.id);
    const portal = principalOf(scopeA, new Map(), 'customer');
    expect((await refusal(run((s) => s.list({}), portal))).status).toBe(403);
  });

  it('another entity sees nothing', async () => {
    const t = await published();
    const inB = principalOf(scopeB, MANAGER);
    expect((await run((s) => s.list({}), inB)).map((x) => x.id)).not.toContain(t.id);
    expect((await refusal(run((s) => s.get(t.id), inB))).status).toBe(404);
    expect(
      (await refusal(run((s) => s.publish(t.id, { expectedVersion: t.version }), inB))).status,
    ).toBe(404);
  });

  it('defaultTemplate and snapshotOf', async () => {
    const t = await published({ layout: 'tinted', name: 'Snapshot source' });
    const d = await run((s) => s.setDefault(t.id, { expectedVersion: t.version }));
    const service = makeService();
    const [dto, snapshot] = await withTx(
      db,
      scopeA,
      systemActor('test'),
      async (tx) =>
        [
          await service.defaultTemplate(tx, scopeA, 'quotation', null),
          await service.snapshotOf(tx, scopeA, t.id),
        ] as const,
      READ_ONLY,
    );
    expect(dto).toEqual(d);
    expect(snapshot).toEqual({
      templateId: t.id,
      name: 'Snapshot source',
      layout: 'tinted',
      blocks: t.blocks,
      signatureBlock: t.signatureBlock,
      takenAt: NOW.toISOString(),
    });
  });

  it('reads a template stored without a signature block, or with part of one, over the defaults', async () => {
    // The column defaults to '{}', so a row written without the block (raw SQL, a seed) has none of its fields.
    const insert = async (signatureBlock?: string) => {
      const block = signatureBlock === undefined ? sql`DEFAULT` : sql`${signatureBlock}::jsonb`;
      const { rows } = await withTx(db, scopeA, systemActor('test'), (tx) =>
        tx.execute<{ id: string }>(
          sql`INSERT INTO app.document_templates (tenant_id, organization_id, document_type, name, layout, signature_block)
              VALUES (${f.tenantId}, ${f.entityId}, 'quotation', 'Stored signature block', 'banded', ${block})
              RETURNING id`,
        ),
      );
      return rows[0]!.id;
    };
    const bare = await insert();
    const partial = await insert('{"showStamp": true}');
    expect((await run((s) => s.get(bare))).signatureBlock).toEqual(
      DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
    );
    expect((await run((s) => s.get(partial))).signatureBlock).toEqual({
      ...DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
      showStamp: true,
    });
    const snapshot = await withTx(
      db,
      scopeA,
      systemActor('test'),
      (tx) => makeService().snapshotOf(tx, scopeA, bare),
      READ_ONLY,
    );
    expect(snapshot.signatureBlock).toEqual(DEFAULT_TEMPLATE_SIGNATURE_BLOCK);
  });

  it('a draft quotation may name only a published quotation template', async () => {
    const caller = {
      current: () => ({
        scope: scopeA,
        actor: { kind: 'user' as const, id: f.ownerUserId, correlationId: 'test-corr' },
        principal: principalOf(scopeA, SALES),
      }),
    };
    const money = {
      toNprSnapshot: () => Promise.reject(new Error('NPR needs no rate')),
    } as unknown as MoneyService;
    const drafting = new DraftingService(
      db,
      new NumberingService(),
      new PricingService(money),
      { assert: () => undefined } as unknown as AuthzService,
      audit,
      caller,
      new CurrencyEnabledService(settings),
    );
    const draft = await create();
    const retired = await published();
    await run((s) => s.retire(retired.id, { expectedVersion: retired.version }));
    for (const templateId of [draft.id, retired.id]) {
      const r = await refusal(drafting.create(goldenCreateBody(f, { templateId }), randomUUID()));
      expect(r).toMatchObject({ status: 400, body: { code: 'template_not_published' } });
    }
    const ok = await published();
    const created = await drafting.create(goldenCreateBody(f, { templateId: ok.id }), randomUUID());
    const version = await withTx(
      db,
      scopeA,
      systemActor('test'),
      async (tx) =>
        await tx.execute<{ template_id: string }>(
          sql`SELECT template_id FROM app.quotation_versions WHERE id = ${created.currentVersionId}`,
        ),
      READ_ONLY,
    );
    expect(version.rows[0]?.template_id).toBe(ok.id);
  });

  it('preview answers a PDF, 503 without the PDF service, 400 for an unknown field', async () => {
    const preview = {
      documentType: 'quotation' as const,
      contractType: null,
      layout: 'ledger' as const,
      blocks: DEFAULT_QUOTATION_TEMPLATE_BLOCKS.map((b) => ({ ...b })),
      signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
    };
    pdf.htmlToPdf.mockReset();
    pdf.htmlToPdf.mockResolvedValue(Buffer.from('%PDF-1.4'));
    const bytes = await run((s) => s.preview(preview));
    expect(bytes.toString()).toBe('%PDF-1.4');
    expect(pdf.htmlToPdf.mock.calls[0]?.[0]).toContain('Inventory and dispatch modules');

    pdf.htmlToPdf.mockRejectedValue(new Error('gotenberg down'));
    const failed = await refusal(run((s) => s.preview(preview)));
    expect(failed).toMatchObject({ status: 503, body: { code: 'template_preview_unavailable' } });

    const withoutPdf = await refusal(
      as(principalOf(scopeA, MANAGER), () => makeService(null).preview(preview)),
    );
    expect(withoutPdf).toMatchObject({
      status: 503,
      body: { code: 'template_preview_unavailable' },
    });

    const unknown = await refusal(
      run((s) =>
        s.preview({
          ...preview,
          blocks: [{ key: 'intro', title: '', body: '{{nope}}', shown: true }],
        }),
      ),
    );
    expect(unknown).toMatchObject({ status: 400, body: { code: 'unknown_merge_field' } });
  });

  it('P9 a contract preview returns a PDF', async () => {
    pdf.htmlToPdf.mockReset();
    pdf.htmlToPdf.mockResolvedValue(Buffer.from('%PDF-1.4'));
    const bytes = await run((s) =>
      s.preview({
        documentType: 'contract',
        contractType: 'nda',
        layout: 'ledger',
        blocks: [
          { key: 'parties', title: 'Parties', body: 'With {{customer.legal_name}}.', shown: true },
        ],
        signatureBlock: DEFAULT_TEMPLATE_SIGNATURE_BLOCK,
      }),
    );
    expect(bytes.toString()).toBe('%PDF-1.4');
    const html = pdf.htmlToPdf.mock.calls[0]?.[0] ?? '';
    expect(html).toContain('Sample');
    expect(html).toContain('With Himal Traders Pvt. Ltd..');
  });
});
