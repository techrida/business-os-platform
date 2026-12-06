import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import type { SearchProvider } from './search-provider';
import { groupHits, parseTypes, type SearchRow } from './search.rules';

const provider = (type: string, label: string, listPath: string): SearchProvider => ({
  type,
  label,
  permission: 'customer.read',
  listPath,
  link: (id) => `${listPath}/${id}`,
  fragment: () => sql`SELECT 1`,
});

const row = (type: string, id: string, title: string): SearchRow => ({
  type,
  id,
  title,
  subtitle: null,
  status: null,
  rank: 1,
});

describe('search rules', () => {
  it('parseTypes splits and trims', () => {
    expect(parseTypes(' lead, ,invoice ')).toEqual(['lead', 'invoice']);
    expect(parseTypes(undefined)).toBeUndefined();
  });

  it('groupHits keeps provider order and leaves out empty types', () => {
    const leadId = '00000000-0000-4000-8000-00000000000a';
    const customerId = '00000000-0000-4000-8000-00000000000b';
    const providers = [
      provider('customer', 'Customers', '/customers'),
      provider('lead', 'Leads', '/leads'),
      provider('invoice', 'Invoices', '/invoices'),
    ];
    const groups = groupHits(
      [row('lead', leadId, 'Lead A'), row('customer', customerId, 'Customer B')],
      providers,
      'acme co',
    );
    expect(groups.map((g) => g.type)).toEqual(['customer', 'lead']);
    expect(groups[0]).toMatchObject({ label: 'Customers', listHref: '/customers?q=acme%20co' });
    expect(groups[1]?.hits).toEqual([
      {
        type: 'lead',
        id: leadId,
        title: 'Lead A',
        subtitle: null,
        status: null,
        href: `/leads/${leadId}`,
      },
    ]);
  });
});
