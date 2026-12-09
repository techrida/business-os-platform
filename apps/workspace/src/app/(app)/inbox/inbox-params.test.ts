import { describe, expect, it } from 'vitest';

import { DOCUMENT_TYPE_OPTIONS, documentTypeLabel } from './inbox-params';

describe('DOCUMENT_TYPE_OPTIONS', () => {
  it('the document type filter lists the as-built types in order', () => {
    expect(DOCUMENT_TYPE_OPTIONS.slice(0, 13)).toEqual([
      { value: 'quotation_version', label: 'Quotation' },
      { value: 'tax_invoice', label: 'Tax invoice' },
      { value: 'credit_note', label: 'Credit note' },
      { value: 'debit_note', label: 'Debit note' },
      { value: 'purchase_request', label: 'Purchase request' },
      { value: 'pr_commitment', label: 'PR commitment' },
      { value: 'po_amendment', label: 'PO amendment' },
      { value: 'po_vendor_change', label: 'PO vendor change' },
      { value: 'emergency_review', label: 'Emergency review' },
      { value: 'match_exception', label: 'Match exception' },
      { value: 'vendor_bill', label: 'Vendor bill' },
      { value: 'payment_request', label: 'Payment request' },
      { value: 'test_memo', label: 'Memo' },
    ]);
    expect(documentTypeLabel('vendor_bill')).toBe('Vendor bill');
    expect(documentTypeLabel('unknown_type')).toBe('unknown_type');
  });
});
