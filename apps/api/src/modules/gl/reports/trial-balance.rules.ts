import type { GlAccountType, TrialBalanceRowDto } from '@bos/contracts';
import { Dec, moneyToString, parseMoney } from '@bos/money-rules';

export interface TbAccount {
  id: string;
  code: string;
  name: string;
  type: GlAccountType;
  parentId: string | null;
  isPostable: boolean;
}
export interface TbSum {
  glAccountId: string;
  opening: string;
  d: string;
  c: string;
}
type Totals = { opening: Dec; debit: Dec; credit: Dec };

const zero = () => new Dec(0);

export function rollUp(
  accounts: readonly TbAccount[],
  sums: readonly TbSum[],
): TrialBalanceRowDto[] {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const own = new Map<string, Totals>();
  for (const sum of sums)
    own.set(sum.glAccountId, {
      opening: parseMoney(sum.opening),
      debit: parseMoney(sum.d),
      credit: parseMoney(sum.c),
    });
  const children = new Map<string | null, TbAccount[]>();
  for (const account of accounts) {
    const list = children.get(account.parentId) ?? [];
    list.push(account);
    children.set(account.parentId, list);
  }
  for (const list of children.values())
    list.sort(
      (a, b) =>
        a.code.localeCompare(b.code, undefined, { sensitivity: 'base' }) ||
        a.id.localeCompare(b.id),
    );
  const descendants = (id: string, depth: number): Totals => {
    if (depth > 50) throw new Error('GL account tree is deeper than 50 levels');
    const ownTotals = own.get(id) ?? { opening: zero(), debit: zero(), credit: zero() };
    const result = { opening: ownTotals.opening, debit: ownTotals.debit, credit: ownTotals.credit };
    for (const child of children.get(id) ?? []) {
      const childTotals = descendants(child.id, depth + 1);
      result.opening = result.opening.plus(childTotals.opening);
      result.debit = result.debit.plus(childTotals.debit);
      result.credit = result.credit.plus(childTotals.credit);
    }
    return result;
  };
  const totals = new Map<string, Totals>();
  const keep = new Set<string>();
  for (const account of accounts) {
    const values = descendants(account.id, 1);
    totals.set(account.id, values);
    if (!values.opening.isZero() || !values.debit.isZero() || !values.credit.isZero()) {
      let current: TbAccount | undefined = account;
      let depth = 0;
      while (current && depth <= 50) {
        keep.add(current.id);
        current = current.parentId ? byId.get(current.parentId) : undefined;
        depth++;
      }
    }
  }
  const rows: TrialBalanceRowDto[] = [];
  const visit = (account: TbAccount, depth: number) => {
    if (depth > 50) throw new Error('GL account tree is deeper than 50 levels');
    if (keep.has(account.id)) {
      const value = totals.get(account.id)!;
      rows.push({
        account: { id: account.id, code: account.code, name: account.name },
        type: account.type,
        depth,
        openingNpr: moneyToString(value.opening),
        debitNpr: moneyToString(value.debit),
        creditNpr: moneyToString(value.credit),
        closingNpr: moneyToString(value.opening.plus(value.debit).minus(value.credit)),
      });
    }
    for (const child of children.get(account.id) ?? []) visit(child, depth + 1);
  };
  for (const root of children.get(null) ?? []) visit(root, 0);
  return rows;
}
