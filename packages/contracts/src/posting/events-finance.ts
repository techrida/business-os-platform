// Finance's posting event types (P7 unit F01): the ten as-built events (schema_version 1, written by recordEvent)
// and every new Finance event (schema_version 2, written by recordPosting). Finance names ledger keys.md 7a, 7b.
// Every component is required: false; the unit that writes the event checks which components it sends.
import type { PostingEventType } from './registry.js';

export const FINANCE_POSTING_EVENTS = [
  {
    eventType: 'invoice_issued',
    owner: 'finance',
    sourceTypes: ['tax_invoice'],
    components: [
      { key: 'goods_net', meaning: 'Net value of the goods lines after discount', required: false },
      {
        key: 'services_net',
        meaning: 'Net value of the service lines after discount',
        required: false,
      },
      { key: 'vat', meaning: 'Output VAT of the document', required: false },
    ],
  },
  {
    eventType: 'debit_note_issued',
    owner: 'finance',
    sourceTypes: ['debit_note'],
    components: [
      { key: 'goods_net', meaning: 'Net value of the goods lines after discount', required: false },
      {
        key: 'services_net',
        meaning: 'Net value of the service lines after discount',
        required: false,
      },
      { key: 'vat', meaning: 'Output VAT of the document', required: false },
    ],
  },
  {
    eventType: 'credit_note_issued',
    owner: 'finance',
    sourceTypes: ['credit_note'],
    components: [
      { key: 'goods_net', meaning: 'Net value of the goods lines credited', required: false },
      { key: 'services_net', meaning: 'Net value of the service lines credited', required: false },
      { key: 'vat', meaning: 'Output VAT credited', required: false },
    ],
  },
  {
    eventType: 'payment_verified',
    owner: 'finance',
    sourceTypes: ['payment'],
    components: [
      { key: 'cash', meaning: 'Amount received into a bank or cash account', required: false },
      {
        key: 'tds_withheld',
        meaning: 'Tax the customer withheld from the receipt',
        required: false,
      },
    ],
    reversedBy: 'payment_reversed',
  },
  {
    eventType: 'payment_reversed',
    owner: 'finance',
    sourceTypes: ['payment'],
    components: [],
  },
  {
    eventType: 'allocation',
    owner: 'finance',
    sourceTypes: ['allocation'],
    components: [
      {
        key: 'ar_advance_applied',
        meaning: 'Customer advance applied to a receivable',
        required: false,
      },
      { key: 'ar_settled', meaning: 'Receivable settled', required: false },
      { key: 'ap_settled', meaning: 'Payable settled', required: false },
      {
        key: 'ap_advance_applied',
        meaning: 'Vendor advance applied to a payable',
        required: false,
      },
      { key: 'fx_loss', meaning: 'Realized exchange loss on settlement', required: false },
      { key: 'fx_gain', meaning: 'Realized exchange gain on settlement', required: false },
    ],
    reversedBy: 'allocation_reversed',
  },
  {
    eventType: 'allocation_reversed',
    owner: 'finance',
    sourceTypes: ['allocation'],
    components: [],
  },
  {
    eventType: 'vendor_bill_posted',
    owner: 'finance',
    sourceTypes: ['vendor_bill'],
    components: [
      { key: 'expense', meaning: 'Bill line charged to an expense account', required: false },
      {
        key: 'grni_clearing',
        meaning: 'Bill line for goods already received into stock',
        required: false,
      },
      { key: 'vat_input', meaning: 'Input VAT of the bill', required: false },
      { key: 'tds', meaning: 'Tax withheld from the vendor', required: false },
    ],
  },
  {
    eventType: 'vendor_debit_note_issued',
    owner: 'finance',
    sourceTypes: ['vendor_debit_note'],
    components: [
      { key: 'expense', meaning: 'Expense reversed by the void', required: false },
      {
        key: 'grni_clearing',
        meaning: 'Goods-received clearing reversed by the void',
        required: false,
      },
      { key: 'vat_input', meaning: 'Input VAT reversed by the void', required: false },
      { key: 'tds', meaning: 'Withheld tax reversed by the void', required: false },
    ],
  },
  {
    eventType: 'vendor_payment_made',
    owner: 'finance',
    sourceTypes: ['vendor_payment'],
    components: [{ key: 'paid', meaning: 'Amount paid to the vendor', required: false }],
    reversedBy: 'finance.vendor_payment.reversed',
  },
  {
    eventType: 'finance.vendor_payment.reversed',
    owner: 'finance',
    sourceTypes: ['vendor_payment'],
    components: [],
  },
  {
    eventType: 'finance.vendor_credit_note.posted',
    owner: 'finance',
    sourceTypes: ['vendor_credit_note'],
    components: [
      { key: 'expense', meaning: 'Expense credited by the vendor', required: false },
      {
        key: 'grni_clearing',
        meaning: 'Goods-received clearing credited by the vendor',
        required: false,
      },
      { key: 'vat_input', meaning: 'Input VAT credited', required: false },
      { key: 'tds', meaning: 'Withheld tax credited', required: false },
    ],
  },
  {
    eventType: 'finance.employee_payout.confirmed',
    owner: 'finance',
    sourceTypes: ['employee_payout'],
    components: [
      { key: 'reimbursement', meaning: 'Expense claim paid to the employee', required: false },
      { key: 'advance', meaning: 'Advance paid to the employee', required: false },
      { key: 'salary', meaning: 'Net salary paid', required: false },
    ],
    reversedBy: 'finance.employee_payout.reversed',
  },
  {
    eventType: 'finance.employee_payout.reversed',
    owner: 'finance',
    sourceTypes: ['employee_payout'],
    components: [],
  },
  {
    eventType: 'finance.employee_refund.confirmed',
    owner: 'finance',
    sourceTypes: ['employee_payout'],
    components: [{ key: 'refund', meaning: 'Amount the employee paid back', required: false }],
    reversedBy: 'finance.employee_refund.reversed',
  },
  {
    eventType: 'finance.employee_refund.reversed',
    owner: 'finance',
    sourceTypes: ['employee_payout'],
    components: [],
  },
  {
    eventType: 'finance.tax_payment.confirmed',
    owner: 'finance',
    sourceTypes: ['tax_payout'],
    components: [
      { key: 'vat', meaning: 'VAT paid to the tax office', required: false },
      { key: 'tds', meaning: 'Withheld tax paid to the tax office', required: false },
    ],
    reversedBy: 'finance.tax_payment.reversed',
  },
  {
    eventType: 'finance.tax_payment.reversed',
    owner: 'finance',
    sourceTypes: ['tax_payout'],
    components: [],
  },
  {
    eventType: 'finance.payroll_run.locked',
    owner: 'finance',
    sourceTypes: ['payroll_run'],
    components: [
      { key: 'earning', meaning: 'Gross earnings of one payroll component', required: false },
      {
        key: 'employer_contribution',
        meaning: 'Employer contribution of one component',
        required: false,
      },
      { key: 'deduction', meaning: 'Deduction of one component', required: false },
      { key: 'advance_recovery', meaning: 'Advances recovered through payroll', required: false },
      { key: 'net_pay', meaning: 'Net pay owed to employees', required: false },
    ],
    reversedBy: 'finance.payroll_run.superseded',
  },
  {
    eventType: 'finance.payroll_run.superseded',
    owner: 'finance',
    sourceTypes: ['payroll_run'],
    components: [],
  },
  {
    eventType: 'finance.bank_entry.confirmed',
    owner: 'finance',
    sourceTypes: ['bank_entry'],
    components: [
      { key: 'transfer_out', meaning: 'Amount leaving the paying account', required: false },
      { key: 'transfer_in', meaning: 'Amount arriving in the receiving account', required: false },
      { key: 'bank_charge', meaning: 'Charge taken by the bank', required: false },
      { key: 'interest', meaning: 'Interest paid by the bank', required: false },
    ],
    reversedBy: 'finance.bank_entry.reversed',
  },
  {
    eventType: 'finance.bank_entry.reversed',
    owner: 'finance',
    sourceTypes: ['bank_entry'],
    components: [],
  },
  {
    eventType: 'finance.receipt.deposit_assigned',
    owner: 'finance',
    sourceTypes: ['payment'],
    components: [
      {
        key: 'deposit',
        meaning: 'Receipt moved to the account it was deposited in',
        required: false,
      },
    ],
    reversedBy: 'finance.receipt.deposit_reversed',
  },
  {
    eventType: 'finance.tax_return.filed',
    owner: 'finance',
    sourceTypes: ['tax_return'],
    components: [
      { key: 'output_vat', meaning: 'Output VAT of the return', required: false },
      { key: 'input_vat', meaning: 'Input VAT of the return', required: false },
    ],
    reversedBy: 'finance.tax_return.reversed',
  },
  {
    eventType: 'finance.tax_return.reversed',
    owner: 'finance',
    sourceTypes: ['tax_return'],
    components: [],
  },
  {
    eventType: 'finance.fx_revaluation.posted',
    owner: 'finance',
    sourceTypes: ['fx_revaluation_run'],
    components: [
      { key: 'ar_gain', meaning: 'Unrealized gain on receivables', required: false },
      { key: 'ar_loss', meaning: 'Unrealized loss on receivables', required: false },
      { key: 'ap_gain', meaning: 'Unrealized gain on payables', required: false },
      { key: 'ap_loss', meaning: 'Unrealized loss on payables', required: false },
      { key: 'bank_gain', meaning: 'Unrealized gain on a bank balance', required: false },
      { key: 'bank_loss', meaning: 'Unrealized loss on a bank balance', required: false },
    ],
    reversedBy: 'finance.fx_revaluation.reversed',
  },
  {
    eventType: 'finance.fx_revaluation.reversed',
    owner: 'finance',
    sourceTypes: ['fx_revaluation_run'],
    components: [],
  },
  {
    eventType: 'finance.depreciation.posted',
    owner: 'finance',
    sourceTypes: ['asset_depreciation_run'],
    components: [
      {
        key: 'depreciation',
        meaning: 'Depreciation of one asset class for the period',
        required: false,
      },
    ],
    reversedBy: 'finance.depreciation.reversed',
  },
  {
    eventType: 'finance.depreciation.reversed',
    owner: 'finance',
    sourceTypes: ['asset_depreciation_run'],
    components: [],
  },
  {
    eventType: 'finance.asset.disposed',
    owner: 'finance',
    sourceTypes: ['asset_disposal'],
    components: [
      { key: 'cost', meaning: 'Cost of the disposed asset', required: false },
      { key: 'accumulated', meaning: 'Depreciation accumulated on it', required: false },
      { key: 'proceeds', meaning: 'Amount received for it', required: false },
      { key: 'gain', meaning: 'Gain on disposal', required: false },
      { key: 'loss', meaning: 'Loss on disposal', required: false },
    ],
  },
  {
    eventType: 'finance.manual_journal.posted',
    owner: 'finance',
    sourceTypes: ['manual_journal'],
    components: [
      { key: 'debit_line', meaning: 'One debit line of the journal', required: false },
      { key: 'credit_line', meaning: 'One credit line of the journal', required: false },
    ],
  },
  {
    eventType: 'finance.opening_item.recorded',
    owner: 'finance',
    sourceTypes: ['opening_receivable', 'opening_payable'],
    components: [
      { key: 'opening_receivable', meaning: 'Opening amount a customer owes', required: false },
      { key: 'opening_payable', meaning: 'Opening amount owed to a vendor', required: false },
      {
        key: 'opening_customer_advance',
        meaning: 'Opening advance received from a customer',
        required: false,
      },
      {
        key: 'opening_vendor_advance',
        meaning: 'Opening advance paid to a vendor',
        required: false,
      },
    ],
  },
  {
    eventType: 'finance.year.closed',
    owner: 'finance',
    sourceTypes: ['fiscal_year_close'],
    components: [
      {
        key: 'income_close',
        meaning: 'Balance of one income account closed to retained earnings',
        required: false,
      },
      {
        key: 'expense_close',
        meaning: 'Balance of one expense account closed to retained earnings',
        required: false,
      },
    ],
    reversedBy: 'finance.year.reopened',
  },
  {
    eventType: 'finance.year.reopened',
    owner: 'finance',
    sourceTypes: ['fiscal_year_close'],
    components: [],
  },
  {
    eventType: 'finance.receipt.deposit_reversed',
    owner: 'finance',
    sourceTypes: ['payment'],
    components: [],
  },
] as const satisfies readonly PostingEventType[];
