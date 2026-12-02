import { expect, it } from 'vitest';
import { emptyValues, newLine, toContent } from './model';

it('sends mixed line classification and omits kind on goods quotations', () => {
  const line = { ...newLine('1'), kind: 'goods' as const, hsCode: '84713000' };
  const values = { ...emptyValues(), supplyType: 'mixed' as const, lines: [line] };
  expect(toContent(values)).toMatchObject({
    supplyType: 'mixed',
    lines: [{ kind: 'goods', hsCode: '84713000' }],
  });
  expect(toContent({ ...values, supplyType: 'goods' }).lines[0]).not.toHaveProperty('kind');
});

it('starts new quotations with goods and services selected', () => {
  expect(emptyValues().supplyType).toBe('mixed');
});
