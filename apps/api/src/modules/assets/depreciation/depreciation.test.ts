import { describe, expect, it } from 'vitest';

import {
  disposalFigures,
  groupComponents,
  monthlyAmount,
  projectSchedule,
  residualOf,
  type DepreciableAsset,
} from './depreciation';

const straightLine: DepreciableAsset = {
  cost: '120000.00',
  method: 'straight_line',
  usefulLifeMonths: 36,
  rateBp: null,
  residualPct: '0',
};

describe('depreciation rules', () => {
  it('straight line over 36 months ends at zero', () => {
    expect(monthlyAmount(straightLine, '120000.00')).toBe('3333.33');
    expect(monthlyAmount(straightLine, '116666.67')).toBe('3333.33');
    expect(monthlyAmount(straightLine, '6666.78')).toBe('3333.33');
    expect(monthlyAmount(straightLine, '3333.45')).toBe('3333.45');
    expect(monthlyAmount(straightLine, '0.00')).toBe('0.00');
  });

  it('straight line stops at the residual', () => {
    const asset = { ...straightLine, cost: '60000.00', usefulLifeMonths: 12, residualPct: '10' };
    expect(residualOf(asset)).toBe('6000.00');
    expect(monthlyAmount(asset, '60000.00')).toBe('4500.00');
    expect(monthlyAmount(asset, '10500.00')).toBe('4500.00');
    expect(monthlyAmount(asset, '6000.00')).toBe('0.00');
  });

  it('diminishing balance uses the falling value', () => {
    const asset: DepreciableAsset = {
      cost: '100000.00',
      method: 'diminishing_balance',
      usefulLifeMonths: null,
      rateBp: 2500,
      residualPct: '0',
    };
    expect(monthlyAmount(asset, '100000.00')).toBe('2083.33');
    expect(monthlyAmount(asset, '97916.67')).toBe('2039.93');
    expect(monthlyAmount(asset, '95876.74')).toBe('1997.43');
  });

  it('diminishing balance with a residual', () => {
    const asset: DepreciableAsset = {
      cost: '50000.00',
      method: 'diminishing_balance',
      usefulLifeMonths: null,
      rateBp: 2000,
      residualPct: '10',
    };
    expect(monthlyAmount(asset, '50000.00')).toBe('833.33');
    expect(monthlyAmount(asset, '49166.67')).toBe('819.44');
  });

  it('caps the last month at the residual', () => {
    const asset: DepreciableAsset = {
      cost: '10000.00',
      method: 'diminishing_balance',
      usefulLifeMonths: null,
      rateBp: 2400,
      residualPct: '10',
    };
    expect(residualOf(asset)).toBe('1000.00');
    expect(monthlyAmount(asset, '1010.00')).toBe('10.00');
  });

  it('opening accumulated depreciation lowers the start value and none gives zero', () => {
    expect(monthlyAmount(straightLine, '80000.00')).toBe('3333.33');
    expect(
      monthlyAmount(
        {
          cost: '25000.00',
          method: 'none',
          usefulLifeMonths: null,
          rateBp: null,
          residualPct: '0',
        },
        '25000.00',
      ),
    ).toBe('0.00');
  });

  it('projects to the residual and computes disposal gain or loss', () => {
    const asset = { ...straightLine, cost: '60000.00', usefulLifeMonths: 12, residualPct: '10' };
    expect(projectSchedule(asset, '15000.00', 12)).toEqual([
      { monthNo: 1, amountNpr: '4500.00', closingNbvNpr: '10500.00' },
      { monthNo: 2, amountNpr: '4500.00', closingNbvNpr: '6000.00' },
    ]);
    expect(
      disposalFigures({ cost: '120000.00', accumulated: '9999.99', proceeds: '115000.00' }),
    ).toEqual({
      nbv: '110000.01',
      gainLoss: '4999.99',
      gain: '4999.99',
      loss: '0.00',
    });
    expect(
      disposalFigures({ cost: '120000.00', accumulated: '9999.99', proceeds: '100000.00' }),
    ).toEqual({
      nbv: '110000.01',
      gainLoss: '-10000.01',
      gain: '0.00',
      loss: '10000.01',
    });
    expect(
      disposalFigures({ cost: '120000.00', accumulated: '9999.99', proceeds: '0.00' }),
    ).toEqual({
      nbv: '110000.01',
      gainLoss: '-110000.01',
      gain: '0.00',
      loss: '110000.01',
    });
  });

  it('groups lines by class and cost centre and drops zero groups', () => {
    expect(
      groupComponents([
        { assetClassId: 'A', costCenterId: 'cc1', amount: '10.00' },
        { assetClassId: 'A', costCenterId: 'cc1', amount: '5.00' },
        { assetClassId: 'A', costCenterId: null, amount: '3.00' },
        { assetClassId: 'B', costCenterId: 'cc1', amount: '0.00' },
      ]),
    ).toEqual([
      { assetClassId: 'A', costCenterId: null, amount: '3.00' },
      { assetClassId: 'A', costCenterId: 'cc1', amount: '15.00' },
    ]);
  });

  it('rounds half up', () => {
    const asset: DepreciableAsset = {
      cost: '100.00',
      method: 'straight_line',
      usefulLifeMonths: 3,
      rateBp: null,
      residualPct: '0',
    };
    expect(monthlyAmount(asset, '100.00')).toBe('33.33');
    expect(monthlyAmount(asset, '66.67')).toBe('33.33');
    expect(monthlyAmount(asset, '33.34')).toBe('33.34');
  });
});
