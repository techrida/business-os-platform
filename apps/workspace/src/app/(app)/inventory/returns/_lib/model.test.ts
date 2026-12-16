import {
  CUSTOMER_RETURN_STATUSES,
  STOCK_RETURN_DISPOSITIONS,
  VENDOR_RETURN_STATUSES,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  CUSTOMER_RETURN_STATUS_LABEL,
  DISPOSITION_LABEL,
  VENDOR_RETURN_STATUS_LABEL,
  decisionText,
  lineMayBeDecided,
  returnHeading,
} from './model';

const sorted = (values: readonly string[]) => [...values].sort();

describe('return page helpers', () => {
  it('labels every status and decision', () => {
    expect(CUSTOMER_RETURN_STATUS_LABEL).toEqual({
      draft: 'Draft',
      authorised: 'Authorised',
      received: 'Received',
      closed: 'Closed',
      cancelled: 'Cancelled',
    });
    expect(VENDOR_RETURN_STATUS_LABEL).toEqual({
      draft: 'Draft',
      dispatched: 'Dispatched',
      settled: 'Settled',
      cancelled: 'Cancelled',
    });
    expect(DISPOSITION_LABEL).toEqual({
      restock: 'Restock',
      scrap: 'Scrap',
      return_to_vendor: 'Return to vendor',
    });
    expect(sorted(Object.keys(CUSTOMER_RETURN_STATUS_LABEL))).toEqual(
      sorted(CUSTOMER_RETURN_STATUSES),
    );
    expect(sorted(Object.keys(VENDOR_RETURN_STATUS_LABEL))).toEqual(
      sorted(VENDOR_RETURN_STATUSES),
    );
    expect(sorted(Object.keys(DISPOSITION_LABEL))).toEqual(sorted(STOCK_RETURN_DISPOSITIONS));
    expect(returnHeading({ number: null })).toBe('Draft return');
    expect(returnHeading({ number: 'RMA-2083-00001' })).toBe('Return RMA-2083-00001');
  });

  it('words a line decision and which lines may still be decided', () => {
    const line = (disposition: string | null, dispositionDocumentId: string | null) => ({
      disposition: disposition as 'restock' | 'scrap' | 'return_to_vendor' | null,
      dispositionDocumentId,
    });
    expect(decisionText(line(null, null))).toBe('Not decided');
    expect(decisionText(line('restock', null))).toBe('Restock');
    expect(decisionText(line('scrap', null))).toBe('Scrap');
    expect(decisionText(line('return_to_vendor', null))).toBe('Waiting for a return to vendor');
    expect(decisionText(line('return_to_vendor', 'doc-1'))).toBe('Return to vendor');
    expect(lineMayBeDecided(line(null, null))).toBe(true);
    expect(lineMayBeDecided(line('restock', null))).toBe(false);
    expect(lineMayBeDecided(line('return_to_vendor', null))).toBe(true);
    expect(lineMayBeDecided(line('return_to_vendor', 'doc-1'))).toBe(false);
    expect(lineMayBeDecided(line('scrap', 'doc-1'))).toBe(true);
  });
});
