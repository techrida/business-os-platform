import type { ExpenseClaimListItemDto } from '@bos/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { ClaimList } from './claim-list';

const CLAIM = '00000000-0000-4000-8000-0000000000c1';
const claim: ExpenseClaimListItemDto = {
  id: CLAIM,
  number: 'EXP-0001',
  employee: {
    id: '00000000-0000-4000-8000-0000000000e1',
    employeeNo: 'D-001',
    displayName: 'Anita Break',
    userId: '00000000-0000-4000-8000-0000000000a1',
  },
  purpose: 'Client visit',
  totalNpr: '3124.50',
  payableNpr: '1800.00',
  status: 'submitted',
  overPolicy: false,
  submittedAt: '2026-12-07T06:00:00.000Z',
  version: 3,
};
const visible = (html: string) =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');

describe('ClaimList', () => {
  it('the list shows status labels and the empty state', () => {
    const html = renderToStaticMarkup(<ClaimList claims={[claim]} canCreate />);
    expect(visible(html)).toContain('Submitted');
    expect(visible(html)).toContain('NPR 3,124.50');
    expect(html).toContain(`href="/expenses/claims/${CLAIM}"`);

    const empty = renderToStaticMarkup(<ClaimList claims={[]} canCreate />);
    expect(visible(empty)).toContain('No expense claims yet');
    expect(visible(empty)).toContain('New claim');
    expect(empty).toContain('href="/expenses/claims/new"');
  });
});
