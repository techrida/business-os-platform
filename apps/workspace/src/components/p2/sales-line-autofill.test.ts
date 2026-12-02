import { expect, it } from 'vitest';
import { fillFromDefault } from './sales-line-autofill';

it('matches without case and replaces only empty or still-autofilled fields', () => {
  const defaults = [{ title: 'Router', hsCode: '85176200', unit: 'pcs' }];
  const line = { description: '', uom: 'box', hsCode: '' };
  expect(fillFromDefault(line, {}, defaults, 'description', 'router', true)).toEqual({
    description: 'router',
    hsCode: '85176200',
  });
  expect(fillFromDefault(line, { uom: 'box' }, defaults, 'description', 'router', true)).toEqual({
    description: 'router',
    hsCode: '85176200',
    uom: 'pcs',
  });
});

it('clears stale defaults while preserving a manually changed unit', () => {
  expect(
    fillFromDefault(
      { description: 'Router', hsCode: '85176200', uom: 'box' },
      { hsCode: '85176200', uom: 'pcs' },
      [],
      'description',
      'Cable',
      true,
    ),
  ).toEqual({ description: 'Cable', hsCode: '' });
});
