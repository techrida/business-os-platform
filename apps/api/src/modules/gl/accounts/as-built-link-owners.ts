// The link owners whose tables exist before P7 (P7 unit F04): expense accounts, company bank accounts and withholding
// codes. Each lists its rows for the links view; the module registers them with GlLinkOwnerRegistry.
import { companyBankAccounts, expenseAccounts, scoped, withholdingCodes } from '@bos/db';
import { asc, eq, sql } from 'drizzle-orm';

import type { GlLinkOwnerRegistry, GlLinkOwnerSource } from '../../ledger/gl-link-owner.registry';
import { kathmanduDay } from '../../quotations/reference/reference.types';

export const expenseAccountLinkOwner: GlLinkOwnerSource = {
  ownerType: 'expense_account',
  async listRows(tx, scope) {
    const t = expenseAccounts;
    const rows = await tx
      .select({ id: t.id, code: t.code, name: t.name, status: t.status })
      .from(t)
      .where(scoped(scope).where(t))
      .orderBy(sql`lower(${t.code})`, asc(t.id));
    return rows.map((r) => ({
      ownerId: r.id,
      label: `${r.code} ${r.name}`,
      active: r.status === 'active',
    }));
  },
};

export const companyBankAccountLinkOwner: GlLinkOwnerSource = {
  ownerType: 'company_bank_account',
  async listRows(tx, scope) {
    const t = companyBankAccounts;
    const rows = await tx
      .select({ id: t.id, name: t.name, status: t.status })
      .from(t)
      .where(scoped(scope).where(t))
      .orderBy(asc(t.name), asc(t.id));
    return rows.map((r) => ({ ownerId: r.id, label: r.name, active: r.status === 'active' }));
  },
};

export const withholdingCodeLinkOwner: GlLinkOwnerSource = {
  ownerType: 'withholding_code',
  async listRows(tx, scope) {
    const t = withholdingCodes;
    const today = kathmanduDay(new Date());
    // The table has no organization_id: withholding codes belong to the tenant.
    const rows = await tx
      .select({ id: t.id, code: t.code, name: t.name, effectiveTo: t.effectiveTo })
      .from(t)
      .where(eq(t.tenantId, scope.tenantId))
      .orderBy(asc(t.code), asc(t.effectiveFrom));
    return rows.map((r) => ({
      ownerId: r.id,
      label: `${r.code} ${r.name}`,
      active: r.effectiveTo === null || r.effectiveTo > today,
    }));
  },
};

export function registerAsBuiltLinkOwners(registry: GlLinkOwnerRegistry): void {
  registry.register(expenseAccountLinkOwner);
  registry.register(companyBankAccountLinkOwner);
  registry.register(withholdingCodeLinkOwner);
}
