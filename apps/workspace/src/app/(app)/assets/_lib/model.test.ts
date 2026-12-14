import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { ratePctToBp, readAssetForm, readAssignForm, readClassForm } from './model';
const id = '6c5c571a-6fb4-46ba-9c8b-a41650e9e122';
describe('asset form parsing', () => {
  it('converts a rate percent to basis points', () => {
    expect(ratePctToBp('12.5')).toBe(1250);
    expect(ratePctToBp('1.234')).toBeNull();
  });
  it('trims and parses an asset form', () => {
    const f = new FormData();
    f.set('name', ' Laptop ');
    f.set('assetClassId', id);
    f.set('acquiredOn', '2026-04-14');
    f.set('cost', '120.00');
    const r = readAssetForm(f);
    expect(r.ok && r.body.name).toBe('Laptop');
  });
  it('reports invalid asset fields', () => {
    const r = readAssetForm(new FormData());
    expect(r.ok).toBe(false);
    if (!r.ok)
      expect(r.errors).toMatchObject({
        name: 'Enter a name',
        assetClassId: 'Choose a class',
        cost: 'Enter a cost above zero with at most two decimals',
      });
  });
  it('parses a valid location holder', () => {
    const f = new FormData();
    f.set('expectedVersion', '1');
    f.set('holderKind', 'location');
    f.set('holderLabel', 'Main office');
    f.set('fromDate', '2026-04-14');
    expect(readAssignForm(f).ok).toBe(true);
  });
  it('requires the useful life for a straight-line class', () => {
    const f = new FormData();
    f.set('name', 'Laptop');
    f.set('method', 'straight_line');
    f.set('residualPct', '0');
    expect(readClassForm(f).ok).toBe(false);
  });
});
