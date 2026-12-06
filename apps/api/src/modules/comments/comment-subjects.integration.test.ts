// Every comment subject checks the parent record's own read reach (unit C01, US-113): a caller without the read
// grant, or any portal caller, reads nothing; `own` reaches the owner (or the project team) and not a colleague.
// Real: migrations, bos_app queries and the eight subject classes. No HTTP, no service.
// Run: pnpm --filter @bos/api exec vitest run src/modules/comments/comment-subjects.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import type { AccessScope, Permission } from '@bos/contracts';
import { customers, leads } from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../platform/authz/principal';
import type { Db } from '../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { CustomerCommentSubject } from '../customers/customer.comment-subject';
import { InvoiceCommentSubject } from '../invoices/invoice.comment-subject';
import { LeadCommentSubject } from '../leads/lead.comment-subject';
import { OpportunityCommentSubject } from '../opportunities/opportunity.comment-subject';
import { PaymentCommentSubject } from '../payments/payment.comment-subject';
import { seedPmProject, type PmSeededProject } from '../pm/testing/pm.fixture';
import { ProjectCommentSubject } from '../projects/project.comment-subject';
import { QuotationCommentSubject } from '../quotations/quotation.comment-subject';
import { SalesOrderCommentSubject } from '../sales-orders/sales-order.comment-subject';
import { COMMENT_SUBJECT_TYPES, type CommentSubject } from './comment-subject';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let db: Db;
let world: PmSeededProject;
let scope: TxScope;
let otherEntity: TxScope;
/** A lead of entity A owned by `ownerA`, and one in entity 2 owned by the same person. */
let leadId = '';
let otherEntityLeadId = '';
let ownerA = '';
let colleagueB = '';

function principalWith(
  grants: ReadonlyMap<Permission, AccessScope>,
  who: { userId?: string; orgKind?: Principal['orgKind']; partyId?: string | null } = {},
): Principal {
  return {
    userId: who.userId ?? randomUUID(),
    zitadelUserId: 'z-subjects-test',
    tenantId: scope.tenantId,
    organizationId: scope.organizationId,
    orgKind: who.orgKind ?? 'staff',
    partyId: who.partyId ?? null,
    idpOrgId: world.scope.idpOrgId,
    roles: [],
    departmentId: null,
    status: 'active',
    grants,
  };
}

const grant = (permission: Permission, reach: AccessScope) => new Map([[permission, reach]]);

function readAs(subject: CommentSubject, p: Principal, id: string): Promise<boolean> {
  return withTx(db, scope, systemActor('test'), (tx) => subject.read(tx, p, id), READ_ONLY);
}

beforeAll(async () => {
  testDb = await createTestDatabase();
  appPool = new Pool({ connectionString: testDb.appUrl, max: 4 });
  db = drizzle({ client: appPool });
  world = await seedPmProject(appPool as never, db);
  scope = { tenantId: world.scope.tenantId, organizationId: world.scope.organizationId };
  [ownerA, colleagueB] = world.memberUserIds;

  const entityId = randomUUID();
  await withTx(db, scope, systemActor('test'), (tx) =>
    tx.execute(
      sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
          VALUES (${entityId}, ${scope.tenantId}, ${entityId}, ${`E-${entityId}`}, ${`E-${entityId}`},
                  ${`E-${entityId}`}, false)`,
    ),
  );
  otherEntity = { tenantId: scope.tenantId, organizationId: entityId };

  const insertLead = (at: TxScope, number: string) =>
    withTx(db, at, systemActor('test'), async (tx) => {
      const [row] = await tx
        .insert(leads)
        .values({
          ...at,
          number,
          title: 'Website for Acme',
          source: 'referral',
          companyName: 'Acme Pvt. Ltd.',
          contactName: 'Sita Rai',
          ownerUserId: ownerA,
        })
        .returning({ id: leads.id });
      return row!.id;
    });
  leadId = await insertLead(scope, 'LD-2026-0001');
  otherEntityLeadId = await insertLead(otherEntity, 'LD-2026-0002');

  await withTx(db, scope, systemActor('test'), async (tx) => {
    await tx
      .update(customers)
      .set({ ownerUserId: ownerA })
      .where(eq(customers.id, world.customerPartyId));
  });
});

afterAll(async () => {
  await appPool?.end();
  await testDb?.drop();
});

describe('comment subjects', () => {
  const cases: [CommentSubject, string, Permission, string][] = [
    [new LeadCommentSubject(), 'lead', 'crm.lead.read', '/leads/x'],
    [new OpportunityCommentSubject(), 'opportunity', 'crm.opportunity.read', '/opportunities/x'],
    [new CustomerCommentSubject(), 'customer', 'customer.read', '/customers/x'],
    [new QuotationCommentSubject(), 'quotation', 'quotation.read', '/quotations/x'],
    [new SalesOrderCommentSubject(), 'sales_order', 'sales_order.read', '/sales-orders/x'],
    [new InvoiceCommentSubject(), 'invoice', 'invoice.read', '/invoices/x'],
    [new PaymentCommentSubject(), 'payment', 'payment.read', '/payments/x'],
    [new ProjectCommentSubject(), 'project', 'project.read', '/projects/x'],
  ];
  /** A real row where the fixture has one, so "no grant" is refused on a record that exists. */
  const rowOf = (type: string): string =>
    ({
      lead: leadId,
      customer: world.customerPartyId,
      sales_order: world.salesOrderId,
      project: world.projectId,
    })[type] ?? randomUUID();

  it('registers the eight subject types', () => {
    expect(cases.map(([s]) => s.type)).toEqual([...COMMENT_SUBJECT_TYPES]);
  });

  it.each(cases)(
    'registers the eight subject types, each refusing a caller without the read grant (%o)',
    async (subject, type, permission, link) => {
      expect(subject.type).toBe(type);
      expect(subject.link('x')).toBe(link);
      const id = rowOf(type);
      expect(await readAs(subject, principalWith(new Map()), id)).toBe(false);
      const portal = principalWith(grant(permission, 'all'), {
        orgKind: 'customer',
        partyId: world.customerPartyId,
      });
      expect(await readAs(subject, portal, id)).toBe(false);
    },
  );

  it('a lead is readable by its owner with own and not by another salesperson', async () => {
    const lead = new LeadCommentSubject();
    const own = grant('crm.lead.read', 'own');
    expect(await readAs(lead, principalWith(own, { userId: ownerA }), leadId)).toBe(true);
    expect(await readAs(lead, principalWith(own, { userId: colleagueB }), leadId)).toBe(false);
    const all = grant('crm.lead.read', 'all');
    expect(await readAs(lead, principalWith(all, { userId: colleagueB }), leadId)).toBe(true);
    expect(await readAs(lead, principalWith(all, { userId: ownerA }), otherEntityLeadId)).toBe(
      false,
    );
  });

  it('a project is readable by a team member with own', async () => {
    const project = new ProjectCommentSubject();
    const own = grant('project.read', 'own');
    const member = world.memberUserIds[0];
    expect(await readAs(project, principalWith(own, { userId: member }), world.projectId)).toBe(
      true,
    );
    expect(
      await readAs(project, principalWith(own, { userId: world.outsiderUserId }), world.projectId),
    ).toBe(false);
  });

  it('a customer is readable with customer.read and labels with its legal name', async () => {
    const customer = new CustomerCommentSubject();
    const own = grant('customer.read', 'own');
    const id = world.customerPartyId;
    expect(await readAs(customer, principalWith(own, { userId: ownerA }), id)).toBe(true);
    expect(await readAs(customer, principalWith(own, { userId: colleagueB }), id)).toBe(false);
    const label = await withTx(
      db,
      scope,
      systemActor('test'),
      (tx) => customer.label(tx, scope, id),
      READ_ONLY,
    );
    expect(label).toBe('Acme Pvt. Ltd.');
  });
});
