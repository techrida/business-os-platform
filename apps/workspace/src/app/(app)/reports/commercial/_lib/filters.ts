import { CURRENCIES, LEAD_SOURCES, type Currency } from '@bos/contracts';

import { isGuid } from '@/components/p2/customers/format';

export interface DashboardParams {
  filters: { from?: string; to?: string; owner?: string; source?: string; currency?: Currency };
  pipelineBy: 'stage' | 'owner';
  quotationsBy: 'status' | 'value';
  expiringWithin: 'd7' | 'd14' | 'd30';
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The dashboard's filters and groupings from the address; anything malformed is dropped. */
export function parseDashboardParams(
  raw: Record<string, string | string[] | undefined>,
): DashboardParams {
  const first = (name: string): string | undefined => {
    const value = raw[name];
    return typeof value === 'string' ? value : value?.[0];
  };
  const keep = (name: string, valid: (value: string) => boolean) => {
    const value = first(name);
    return value !== undefined && valid(value) ? { [name]: value } : {};
  };
  const within = first('expiringWithin');
  return {
    filters: {
      ...keep('from', (v) => DAY.test(v)),
      ...keep('to', (v) => DAY.test(v)),
      ...keep('owner', isGuid),
      ...keep('source', (v) => (LEAD_SOURCES as readonly string[]).includes(v)),
      ...keep('currency', (v) => (CURRENCIES as readonly string[]).includes(v)),
    },
    pipelineBy: first('pipelineBy') === 'owner' ? 'owner' : 'stage',
    quotationsBy: first('quotationsBy') === 'value' ? 'value' : 'status',
    expiringWithin: within === 'd7' || within === 'd14' || within === 'd30' ? within : 'd30',
  };
}
