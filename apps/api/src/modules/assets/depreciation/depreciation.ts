import { Dec, moneyToString, roundMoney } from '@bos/money-rules';

export interface DepreciableAsset {
  cost: string;
  method: 'straight_line' | 'diminishing_balance' | 'none';
  usefulLifeMonths: number | null;
  rateBp: number | null;
  residualPct: string;
}

/** Residual value, rounded to the nearest rupee cent. */
export function residualOf(asset: DepreciableAsset): string {
  return moneyToString(roundMoney(new Dec(asset.cost).times(asset.residualPct).div(100)));
}

/** One month's depreciation for an asset whose net book value before the month is openingNbv. */
export function monthlyAmount(asset: DepreciableAsset, openingNbv: string): string {
  if (asset.method === 'none') return '0.00';

  const residual = new Dec(residualOf(asset));
  const opening = new Dec(openingNbv);
  const remaining = roundMoney(opening.minus(residual));
  if (!remaining.gt(0)) return '0.00';

  let amount: Dec;
  if (asset.method === 'straight_line') {
    if (asset.usefulLifeMonths === null || asset.usefulLifeMonths < 1) {
      throw new RangeError('Straight-line depreciation needs a useful life in months');
    }
    amount = roundMoney(new Dec(asset.cost).minus(residual).div(asset.usefulLifeMonths));
  } else {
    if (asset.rateBp === null || asset.rateBp < 1) {
      throw new RangeError('Diminishing-balance depreciation needs a yearly rate above zero');
    }
    amount = roundMoney(opening.times(asset.rateBp).div(120000));
  }

  if (amount.gt(remaining)) amount = remaining;
  if (remaining.minus(amount).lt(1)) amount = remaining;
  if (amount.lt(0)) amount = new Dec(0);
  return moneyToString(amount);
}

/** The next `months` months from openingNbv, stopping once the residual is reached. */
export function projectSchedule(
  asset: DepreciableAsset,
  openingNbv: string,
  months: number,
): { monthNo: number; amountNpr: string; closingNbvNpr: string }[] {
  const rows: { monthNo: number; amountNpr: string; closingNbvNpr: string }[] = [];
  let opening = new Dec(openingNbv);
  for (let monthNo = 1; monthNo <= months; monthNo += 1) {
    const amountNpr = monthlyAmount(asset, moneyToString(opening));
    if (amountNpr === '0.00') break;
    opening = roundMoney(opening.minus(amountNpr));
    rows.push({ monthNo, amountNpr, closingNbvNpr: moneyToString(opening) });
  }
  return rows;
}

/** Disposal arithmetic. */
export function disposalFigures(input: { cost: string; accumulated: string; proceeds: string }): {
  nbv: string;
  gainLoss: string;
  gain: string;
  loss: string;
} {
  const nbv = roundMoney(new Dec(input.cost).minus(input.accumulated));
  const gainLoss = roundMoney(new Dec(input.proceeds).minus(nbv));
  return {
    nbv: moneyToString(nbv),
    gainLoss: moneyToString(gainLoss),
    gain: gainLoss.gt(0) ? moneyToString(gainLoss) : '0.00',
    loss: gainLoss.lt(0) ? moneyToString(gainLoss.negated()) : '0.00',
  };
}

/** Group depreciation lines by asset class and cost centre, omitting zero totals. */
export function groupComponents(
  lines: { assetClassId: string; costCenterId: string | null; amount: string }[],
): { assetClassId: string; costCenterId: string | null; amount: string }[] {
  const groups = new Map<
    string,
    { assetClassId: string; costCenterId: string | null; amount: Dec }
  >();
  for (const line of lines) {
    const key = `${line.assetClassId}\u0000${line.costCenterId ?? ''}`;
    const group = groups.get(key);
    if (group) group.amount = roundMoney(group.amount.plus(line.amount));
    else groups.set(key, { ...line, amount: roundMoney(new Dec(line.amount)) });
  }

  return [...groups.values()]
    .filter((group) => !group.amount.isZero())
    .sort((left, right) => {
      if (left.assetClassId !== right.assetClassId) {
        return left.assetClassId < right.assetClassId ? -1 : 1;
      }
      if (left.costCenterId === right.costCenterId) return 0;
      if (left.costCenterId === null) return -1;
      if (right.costCenterId === null) return 1;
      return left.costCenterId < right.costCenterId ? -1 : 1;
    })
    .map(({ assetClassId, costCenterId, amount }) => ({
      assetClassId,
      costCenterId,
      amount: moneyToString(amount),
    }));
}
