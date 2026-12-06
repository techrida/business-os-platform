// Leads in the global search (unit C06): the lead list's search columns and reach.
import { leads } from '@bos/db';
import { sql } from 'drizzle-orm';

import { scopeWhereFor } from '../../platform/authz/authz.service';
import { searchFragment, type SearchProvider } from '../search/search-provider';
import { SEARCH_COLUMNS } from './leads.service';

export const LEAD_SEARCH: SearchProvider = {
  type: 'lead',
  label: 'Leads',
  permission: 'crm.lead.read',
  listPath: '/leads',
  link: (id) => `/leads/${id}`,
  fragment: (q, principal) =>
    searchFragment({
      type: 'lead',
      q,
      from: sql`${leads}`,
      id: sql`${leads.id}`,
      title: sql`${leads.title}`,
      subtitle: sql`${leads.number} || ' · ' || ${leads.companyName}`,
      status: sql`${leads.stage}`,
      columns: SEARCH_COLUMNS,
      reach: scopeWhereFor(principal, leads, 'crm.lead.read'),
    }),
};
