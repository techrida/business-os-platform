/** Quantities in views have four decimal places; show only the meaningful digits. */
export function quantityText(value: string): string {
  if (!/^-?\d+(\.\d+)?$/.test(value)) return value;
  const trimmed = value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value;
  return /^-0+$/.test(trimmed) ? '0' : trimmed;
}
