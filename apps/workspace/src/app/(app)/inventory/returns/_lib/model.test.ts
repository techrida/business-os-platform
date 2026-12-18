import { describe, expect, it } from 'vitest';

import { decisionText, lineMayBeDecided, returnHeading } from './model';

describe('return page helpers', () => {
  it('words the return heading', () => {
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
