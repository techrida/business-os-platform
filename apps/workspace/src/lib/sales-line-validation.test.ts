import { expect, it } from 'vitest';
import { validateSalesLine } from './sales-line-validation';
it('accepts inline units and requires HS only on goods lines under Required', () => {
  const options = {
    titles: [],
    defaults: [],
    units: ['pcs'],
    hsCodes: [],
    hsMode: 'required' as const,
  };
  expect(validateSalesLine({ uom: 'old' }, 'goods', options)).not.toHaveProperty('uom');
  expect(validateSalesLine({ uom: 'pcs' }, 'goods', options)).toHaveProperty('hsCode');
  expect(validateSalesLine({ uom: 'pcs', kind: 'service' }, 'mixed', options)).toEqual({});
});
