import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { LinkedContractCard } from './linked-contract-card';

describe('LinkedContractCard', () => {
  it('shows the contract number and status', () => {
    const html = renderToStaticMarkup(
      <LinkedContractCard
        contract={{
          id: '11111111-1111-4111-8111-111111111111',
          number: 'CON-2083-0004',
          status: 'active',
        }}
      />,
    );

    expect(html).toMatch(/<h2[^>]*>Contract<\/h2>/);
    expect(html).toContain('href="/contracts/11111111-1111-4111-8111-111111111111"');
    expect(html).toContain('CON-2083-0004');
    expect(html).toContain('Active');
  });
});
