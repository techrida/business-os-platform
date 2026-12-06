// Contracts in the global search (unit C15): the number and title, plus the customer's name for a caller who may
// read customers.
import type { SearchProvider } from '../search/search-provider';

export const CONTRACT_SEARCH: SearchProvider = {
  type: 'contract',
  label: 'Contracts',
  permission: 'contract.read',
  listPath: '/contracts',
  link: (id) => `/contracts/${id}`,
  fragment: () => {
    throw new Error('not implemented');
  },
};
