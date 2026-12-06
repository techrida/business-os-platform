// The link owners whose tables exist before P7 (P7 unit F04): expense accounts, company bank accounts and withholding
// codes. Each lists its rows for the links view; the module registers them with GlLinkOwnerRegistry.
import type { GlLinkOwnerRegistry, GlLinkOwnerSource } from '../../ledger/gl-link-owner.registry';

const notImplemented = (): never => {
  throw new Error('not implemented');
};

export const expenseAccountLinkOwner: GlLinkOwnerSource = {
  ownerType: 'expense_account',
  listRows: notImplemented,
};

export const companyBankAccountLinkOwner: GlLinkOwnerSource = {
  ownerType: 'company_bank_account',
  listRows: notImplemented,
};

export const withholdingCodeLinkOwner: GlLinkOwnerSource = {
  ownerType: 'withholding_code',
  listRows: notImplemented,
};

export function registerAsBuiltLinkOwners(registry: GlLinkOwnerRegistry): void {
  registry.register(expenseAccountLinkOwner);
  registry.register(companyBankAccountLinkOwner);
  registry.register(withholdingCodeLinkOwner);
}
