// Local unified-schema world builder for the GL loader harness. The shared harness's newWorld still writes the
// legacy customers/vendors columns, so the stock-match and bank tie-out suites under this unit build worlds here
// against app.parties and the slim profiles while keeping the same World shape.
import { randomUUID } from 'node:crypto';

import {
  createCompanyBankAccount,
  createExpenseAccount,
  createParty,
  createStaffUser,
  createTenantWithEntity,
} from '@bos/db';
import { sql } from 'drizzle-orm';

import type { Db } from '../../../../../platform/db/db.module';
import { systemActor, withTx, type Actor, type TxScope } from '../../../../../platform/db/tx';

export interface UnifiedLoaderWorld {
  scope: TxScope;
  idpOrgId: string;
  user: Actor;
  verifierUserId: string;
  customerId: string;
  vendorId: string;
  taxCodeCreditable: string;
  taxCodeNonCreditable: string;
  taxCodeExempt: string;
  withholdingCodeId: string;
  expenseAccountId: string;
  bankAccountId: string;
}

export interface UnifiedWorldHost {
  appPool: import('@bos/db').DbHandle['pool'];
  db: Db;
}

let worldSeq = 0;

export async function createUnifiedGlWorld(host: UnifiedWorldHost): Promise<UnifiedLoaderWorld> {
  const { appPool, db } = host;
  const { tenantId, organizationId, idpOrgId } = await createTenantWithEntity(appPool);
  const scope = { tenantId, organizationId };
  const { userId } = await createStaffUser(appPool, {
    ...scope,
    idpOrgId,
    roleKeys: ['finance'],
  });
  const { userId: verifierUserId } = await createStaffUser(appPool, {
    ...scope,
    idpOrgId,
    roleKeys: ['finance'],
  });
  const user: Actor = {
    kind: 'user',
    id: userId,
    correlationId: `gl-loaders-test:${randomUUID()}`,
  };
  const customer = await createParty(appPool, { tenantId, organizationId, kind: 'customer' });
  const vendor = await createParty(appPool, { tenantId, organizationId, kind: 'vendor' });
  const expenseAccount = await createExpenseAccount(appPool, scope);
  const bankAccount = await createCompanyBankAccount(appPool, scope);
  const pan = String(400_000_000 + (worldSeq += 1));

  const ids = await withTx(db, scope, systemActor('harness'), async (tx) => {
    await tx.execute(sql`
      UPDATE app.parties
         SET legal_name = 'Himal Traders Pvt. Ltd.', country = 'NP',
             address_line = 'Thamel 4', address_city = 'Kathmandu'
       WHERE tenant_id = ${tenantId}::uuid AND id = ${customer.partyId}::uuid`);
    await tx.execute(sql`
      INSERT INTO app.customers (id, tenant_id)
      VALUES (${customer.partyId}::uuid, ${tenantId}::uuid)`);
    await tx.execute(sql`
      UPDATE app.parties
         SET legal_name = 'Everest Suppliers', pan_vat_no = ${pan}, country = 'NP'
       WHERE tenant_id = ${tenantId}::uuid AND id = ${vendor.partyId}::uuid`);
    await tx.execute(sql`
      INSERT INTO app.vendors (id, tenant_id, status, created_by, approved_by)
      VALUES (${vendor.partyId}::uuid, ${tenantId}::uuid, 'approved',
              ${userId}::uuid, ${verifierUserId}::uuid)`);
    await tx.execute(sql`
      INSERT INTO app.vendor_accounts (tenant_id, organization_id, vendor_id, active)
      VALUES (${tenantId}::uuid, ${organizationId}::uuid, ${vendor.partyId}::uuid, true)`);
    const vatCred = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
      VALUES (${tenantId}::uuid, 'VAT13', 'VAT 13% Creditable', 'vat', 1300, true, '2000-01-01')
      RETURNING id`);
    const vatNonCred = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
      VALUES (${tenantId}::uuid, 'VAT13NC', 'VAT 13% Non-Creditable', 'vat', 1300, false, '2000-01-01')
      RETURNING id`);
    const exempt = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.tax_codes (tenant_id, code, name, kind, rate_bp, creditable, effective_from)
      VALUES (${tenantId}::uuid, 'EXEMPT', 'Exempt', 'exempt', 0, false, '2000-01-01')
      RETURNING id`);
    const wht = await tx.execute<{ id: string }>(sql`
      INSERT INTO app.withholding_codes (tenant_id, code, name, applies_to, rate_bp, effective_from)
      VALUES (${tenantId}::uuid, 'TDS15', 'TDS 1.5%', 'both', 150, '2000-01-01')
      RETURNING id`);
    return {
      taxCodeCreditable: vatCred.rows[0]!.id,
      taxCodeNonCreditable: vatNonCred.rows[0]!.id,
      taxCodeExempt: exempt.rows[0]!.id,
      withholdingCodeId: wht.rows[0]!.id,
    };
  });

  return {
    scope,
    idpOrgId,
    user,
    verifierUserId,
    customerId: customer.partyId,
    vendorId: vendor.partyId,
    ...ids,
    expenseAccountId: expenseAccount.id,
    bankAccountId: bankAccount.id,
  };
}
