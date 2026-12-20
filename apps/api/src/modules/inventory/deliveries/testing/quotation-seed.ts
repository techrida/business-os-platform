// Local unified-schema counterpart of the shared quotation fixture seed, used by the delivery-order and
// serial-register integration harnesses while the shared quotation fixture keeps the legacy customer columns.
import { randomUUID } from 'node:crypto';

import {
  createParty,
  createStaffUser,
  createTenantWithEntity,
  opportunities,
  taxCodes,
  type FixturePool,
} from '@bos/db';
import { sql } from 'drizzle-orm';

import type { Db } from '../../../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../../../platform/db/tx';

/** A drizzle database made with `drizzle({ client: pool })`: the @bos/db fixtures need the pool behind it. */
export type QuotationFixtureDb = Db & { $client: FixturePool };

export interface QuotationFixture {
  tenantId: string;
  /** Entity A: the tenant's default entity, the acting entity of the tests. */
  entityId: string;
  /** Entity B: another legal entity of the same tenant. */
  otherEntityId: string;
  /** The customer's party id, which is also its customers.id. */
  customerPartyId: string;
  /** An opportunity of entity A for the customer, owned by `ownerUserId`. */
  opportunityId: string;
  /** An opportunity of entity B for the same customer. */
  otherEntityOpportunityId: string;
  /** VAT 13% (rate_bp 1300), in force from 2020-01-01, open-ended. */
  taxCodeVat13Id: string;
  /** Exempt (rate_bp 0), in force from 2020-01-01, open-ended. */
  taxCodeExemptId: string;
  /** An active staff user of entity A. */
  ownerUserId: string;
}

export async function seedQuotationFixture(db: QuotationFixtureDb): Promise<QuotationFixture> {
  const pool = db.$client;
  const tenant = await createTenantWithEntity(pool);
  const { tenantId } = tenant;
  const scopeA: TxScope = { tenantId, organizationId: tenant.organizationId };
  const actor = systemActor('quotation-fixture');

  await withTx(db, scopeA, actor, (tx) =>
    tx.execute(sql`
    INSERT INTO app.sales_units (tenant_id, code)
    SELECT ${tenantId}, unnest(ARRAY['lot', 'day', 'pcs', 'job', 'each', 'unit'])
    ON CONFLICT DO NOTHING
  `),
  );

  const otherEntityId = randomUUID();
  await withTx(db, scopeA, actor, (tx) =>
    tx.execute(
      sql`INSERT INTO app.organizations (id, tenant_id, organization_id, name, code, legal_name, is_default)
          VALUES (${otherEntityId}, ${tenantId}, ${otherEntityId}, ${`E-${otherEntityId}`},
                  ${`E-${otherEntityId}`}, ${`E-${otherEntityId}`}, false)`,
    ),
  );
  const scopeB: TxScope = { tenantId, organizationId: otherEntityId };

  const { userId: ownerUserId } = await createStaffUser(pool, {
    ...scopeA,
    idpOrgId: tenant.idpOrgId,
  });

  const { partyId: customerPartyId } = await createParty(pool, { tenantId, kind: 'customer' });
  await withTx(db, scopeA, actor, async (tx) => {
    await tx.execute(sql`
      UPDATE app.parties
         SET legal_name = 'Acme Pvt. Ltd.', country = 'NP', address_line = '1 Durbar Marg',
             address_city = 'Kathmandu'
       WHERE tenant_id = ${tenantId} AND id = ${customerPartyId}
    `);
    await tx.execute(
      sql`INSERT INTO app.customers (id, tenant_id) VALUES (${customerPartyId}, ${tenantId})`,
    );
  });

  const [vat13, exempt] = await withTx(db, scopeA, actor, (tx) =>
    tx
      .insert(taxCodes)
      .values([
        {
          tenantId,
          code: 'VAT13',
          name: 'VAT 13%',
          kind: 'vat',
          rateBp: 1300,
          creditable: true,
          effectiveFrom: '2020-01-01',
        },
        {
          tenantId,
          code: 'EXEMPT',
          name: 'Exempt',
          kind: 'exempt',
          rateBp: 0,
          creditable: false,
          effectiveFrom: '2020-01-01',
        },
      ])
      .returning({ id: taxCodes.id }),
  );

  const seedOpportunity = async (scope: TxScope): Promise<string> => {
    const [row] = await withTx(db, scope, actor, (tx) =>
      tx
        .insert(opportunities)
        .values({
          ...scope,
          number: `DEAL-${randomUUID().slice(0, 8)}`,
          name: 'Acme website',
          customerId: customerPartyId,
          ownerUserId,
          stage: 'qualified',
        })
        .returning({ id: opportunities.id }),
    );
    return row!.id;
  };

  return {
    tenantId,
    entityId: scopeA.organizationId,
    otherEntityId,
    customerPartyId,
    opportunityId: await seedOpportunity(scopeA),
    otherEntityOpportunityId: await seedOpportunity(scopeB),
    taxCodeVat13Id: vat13!.id,
    taxCodeExemptId: exempt!.id,
    ownerUserId,
  };
}
