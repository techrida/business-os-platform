import { expect, it } from 'vitest';
import { salesLineErrors } from './sales-line-errors';
it('puts a rejection on the field of the rejected line', () => {
  expect(
    salesLineErrors({
      status: 422,
      body: {
        error: { code: 'line_classification', issues: [{ lineNo: 2, code: 'hs_code_required' }] },
      },
    }),
  ).toEqual({ 'lines.1.hsCode': 'Choose an HS code.' });
});

it('puts a submit refused for a missing supply type on the supply type, as save does', () => {
  expect(
    salesLineErrors({
      status: 422,
      body: { error: { code: 'supply_type_required', details: { field: 'supplyType' } } },
    }),
  ).toEqual({ supplyType: 'Choose a supply type.' });
});
