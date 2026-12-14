// The owner types a gl_account_links row can point at (P7 unit F01; Finance names ledger keys.md section 9).
// Listed in full in Wave 0 so the links tab (F04) shows an owner type before its table exists. The rows of each
// owner are listed by the source a unit registers with GlLinkOwnerRegistry (apps/api modules/ledger).
export interface GlLinkOwnerDef {
  ownerType: string;
  label: string;
  purposes: readonly string[];
  lane: 'finance' | 'supply' | 'people';
}

export const GL_LINK_OWNERS: readonly GlLinkOwnerDef[] = [
  {
    ownerType: 'expense_account',
    label: 'Expense account',
    purposes: ['expense'],
    lane: 'finance',
  },
  { ownerType: 'company_bank_account', label: 'Bank account', purposes: ['bank'], lane: 'finance' },
  { ownerType: 'cash_account', label: 'Cash account', purposes: ['cash'], lane: 'finance' },
  {
    ownerType: 'withholding_code',
    label: 'Withholding code',
    purposes: ['liability'],
    lane: 'finance',
  },
  {
    ownerType: 'asset_class',
    label: 'Asset class',
    purposes: ['cost', 'accumulated_depreciation', 'depreciation_expense', 'disposal'],
    lane: 'finance',
  },
  {
    ownerType: 'payroll_component',
    label: 'Payroll component',
    purposes: ['expense', 'liability'],
    lane: 'finance',
  },
  {
    ownerType: 'catalog_category',
    label: 'Item category',
    purposes: ['inventory', 'cogs', 'stock_adjustment'],
    lane: 'supply',
  },
  { ownerType: 'gl_account', label: 'Ledger account', purposes: ['self'], lane: 'finance' },
  { ownerType: 'travel_advance', label: 'Travel advance', purposes: [], lane: 'people' },
];
