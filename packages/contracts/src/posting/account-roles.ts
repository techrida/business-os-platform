// The account roles of gl_account_roles.role_key (P7 unit F01; Finance names ledger keys.md section 8).
// required: true means "Start trial" refuses while the role has no account (F08).
import { z } from 'zod';

import type { GlAccountType } from './books.js';

export const GL_ACCOUNT_ROLE_KEYS = [
  'ar_control',
  'customer_advances',
  'ap_control',
  'vendor_advances',
  'employee_payable',
  'employee_advances',
  'salary_payable',
  'vat_output',
  'vat_input',
  'vat_settlement',
  'tds_payable',
  'tds_receivable',
  'bank_unassigned',
  'revenue_goods',
  'revenue_services',
  'deferred_revenue',
  'grni',
  'cogs',
  'stock_adjustment',
  'purchase_price_variance',
  'vendor_claims',
  'landed_cost_clearing',
  'asset_clearing',
  'fx_realized',
  'fx_unrealized',
  'bank_charges',
  'interest_income',
  'asset_disposal',
  'rounding',
  'opening_balance_equity',
  'retained_earnings',
  'advance_write_off',
] as const;
export const GlAccountRoleKeySchema = z.enum(GL_ACCOUNT_ROLE_KEYS);
export type GlAccountRoleKey = z.infer<typeof GlAccountRoleKeySchema>;

export interface GlAccountRoleDef {
  key: GlAccountRoleKey;
  label: string;
  accountType: GlAccountType;
  required: boolean;
}

export const GL_ACCOUNT_ROLES: readonly GlAccountRoleDef[] = [
  { key: 'ar_control', label: 'Trade receivables', accountType: 'asset', required: true },
  {
    key: 'customer_advances',
    label: 'Advances from customers',
    accountType: 'liability',
    required: true,
  },
  { key: 'ap_control', label: 'Trade payables', accountType: 'liability', required: true },
  { key: 'vendor_advances', label: 'Advances to vendors', accountType: 'asset', required: true },
  {
    key: 'employee_payable',
    label: 'Payable to employees',
    accountType: 'liability',
    required: false,
  },
  {
    key: 'employee_advances',
    label: 'Advances to employees',
    accountType: 'asset',
    required: false,
  },
  { key: 'salary_payable', label: 'Salaries payable', accountType: 'liability', required: false },
  { key: 'vat_output', label: 'VAT on sales', accountType: 'liability', required: true },
  { key: 'vat_input', label: 'VAT on purchases', accountType: 'asset', required: true },
  {
    key: 'vat_settlement',
    label: 'VAT payable or refundable',
    accountType: 'liability',
    required: false,
  },
  { key: 'tds_payable', label: 'TDS payable', accountType: 'liability', required: true },
  { key: 'tds_receivable', label: 'TDS receivable', accountType: 'asset', required: true },
  {
    key: 'bank_unassigned',
    label: 'Receipts not yet assigned to a bank',
    accountType: 'asset',
    required: true,
  },
  { key: 'revenue_goods', label: 'Sales of goods', accountType: 'income', required: true },
  { key: 'revenue_services', label: 'Sales of services', accountType: 'income', required: true },
  { key: 'deferred_revenue', label: 'Deferred revenue', accountType: 'liability', required: false },
  { key: 'grni', label: 'Goods received not invoiced', accountType: 'liability', required: false },
  { key: 'cogs', label: 'Cost of goods sold', accountType: 'expense', required: false },
  { key: 'stock_adjustment', label: 'Stock adjustments', accountType: 'expense', required: false },
  {
    key: 'purchase_price_variance',
    label: 'Purchase price variance',
    accountType: 'expense',
    required: false,
  },
  { key: 'vendor_claims', label: 'Claims on vendors', accountType: 'asset', required: false },
  {
    key: 'landed_cost_clearing',
    label: 'Landed cost clearing',
    accountType: 'liability',
    required: false,
  },
  { key: 'asset_clearing', label: 'Asset clearing', accountType: 'asset', required: false },
  {
    key: 'fx_realized',
    label: 'Exchange differences, realized',
    accountType: 'expense',
    required: true,
  },
  {
    key: 'fx_unrealized',
    label: 'Exchange differences, unrealized',
    accountType: 'expense',
    required: false,
  },
  { key: 'bank_charges', label: 'Bank charges', accountType: 'expense', required: false },
  { key: 'interest_income', label: 'Interest income', accountType: 'income', required: false },
  {
    key: 'asset_disposal',
    label: 'Gain or loss on asset disposal',
    accountType: 'expense',
    required: false,
  },
  { key: 'rounding', label: 'Rounding', accountType: 'expense', required: true },
  {
    key: 'opening_balance_equity',
    label: 'Opening balances',
    accountType: 'equity',
    required: false,
  },
  { key: 'retained_earnings', label: 'Retained earnings', accountType: 'equity', required: false },
  {
    key: 'advance_write_off',
    label: 'Employee advances written off',
    accountType: 'expense',
    required: false,
  },
];
