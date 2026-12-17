export const NO_STOCK_ACCESS = 'Your roles do not include stock.';

/** '4.0000' gives '4'; '2.5000' gives '2.5'; '-3.0000' gives '-3'; '0.0000' gives '0'. */
export function quantityText(value: string): string {
  if (!/^-?\d+(\.\d+)?$/.test(value)) return value;
  const trimmed = value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
  return /^-0+$/.test(trimmed) ? '0' : trimmed;
}

/** The whole-units count of a quantity string, or 0 when it is not a whole number. */
export function serialCount(quantity: string): number {
  const parsed = /^\d+(?:\.\d+)?$/.test(quantity) ? Number(quantity) : Number.NaN;
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}
