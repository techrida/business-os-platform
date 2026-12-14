import { Dec, moneyToString, parseMoney } from '@bos/money-rules';
import type { AssetDepreciationMethod } from '@bos/contracts';
export const FIXED_ASSET_SERIES = 'FA';
export const FIXED_ASSET_OWNER_TYPE = 'fixed_asset';
export const ASSET_CLASS_OWNER_TYPE = 'asset_class';
export const REQUIRED_CLASS_LINK_PURPOSES = [
  'cost',
  'accumulated_depreciation',
  'depreciation_expense',
] as const;
export const BILL_STATUSES_FOR_ASSETS = ['approved', 'partially_paid', 'paid'] as const;
export const LIVE_EMPLOYEE_STATUSES = ['onboarding', 'active'] as const;
export const ASSET_LOCKED_FIELDS = [
  'cost',
  'openingAccumulated',
  'assetClassId',
  'acquiredOn',
  'purchaseOrderLineId',
  'receiptLineId',
  'receiptSerialId',
  'vendorBillLineId',
] as const;
export function numberingInstant(acquiredOn: string): Date {
  return new Date(`${acquiredOn}T12:00:00+05:45`);
}
export function sourceCapacity(quantity: string): number {
  const d = new Dec(quantity);
  return d.lte(0) ? 0 : Math.max(1, d.floor().toNumber());
}
export function netBookValue(cost: string, accumulated: string): string {
  return moneyToString(parseMoney(cost).minus(parseMoney(accumulated)));
}
export function missingLinkPurposes(present: readonly string[]): string[] {
  return REQUIRED_CLASS_LINK_PURPOSES.filter((purpose) => !present.includes(purpose));
}
export function lockedFieldsChanged(
  row: Record<string, unknown>,
  patch: Record<string, unknown>,
): string[] {
  const asScalar = (value: unknown) =>
    typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  return ASSET_LOCKED_FIELDS.filter(
    (key) =>
      patch[key] !== undefined &&
      (key === 'cost' || key === 'openingAccumulated'
        ? !parseMoney(asScalar(row[key])).eq(parseMoney(asScalar(patch[key])))
        : row[key] !== patch[key]),
  );
}
export function escapeLike(text: string): string {
  return text.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}
export function defined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}
export function assetMethodIssue(v: {
  method?: AssetDepreciationMethod;
  rateBp?: number | null;
  usefulLifeMonths?: number | null;
}): string | null {
  if (v.method === 'straight_line' && v.usefulLifeMonths == null)
    return 'A straight-line class needs a useful life in months';
  if (v.method === 'diminishing_balance' && (v.rateBp == null || v.rateBp < 1))
    return 'A diminishing-balance class needs a yearly rate above zero';
  return null;
}
