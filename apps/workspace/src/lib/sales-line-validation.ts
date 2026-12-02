import type { SalesLineOptions, SupplyKind, SupplyType } from '@bos/contracts';
export function validateSalesLine(
  line: { uom: string; kind?: SupplyKind | null; hsCode?: string | null },
  type: SupplyType | '' | null | undefined,
  options: SalesLineOptions | null | undefined,
) {
  const errors: Partial<Record<'kind' | 'hsCode' | 'uom', string>> = {};
  if (!line.uom.trim() || line.uom.trim().length > 20)
    errors.uom = 'Enter a unit of up to 20 characters.';
  if (type === 'mixed' && !line.kind) errors.kind = 'Choose a line type.';
  if (type === 'goods' || (type === 'mixed' && line.kind === 'goods')) {
    if (options?.hsMode === 'required' && !line.hsCode) errors.hsCode = 'Choose an HS code.';
    if (
      line.hsCode &&
      options?.hsMode !== 'off' &&
      !/^\d{4,10}$/.test(line.hsCode.replace(/[. ]/g, ''))
    )
      errors.hsCode = 'Enter an HS code of 4 to 10 digits.';
  }
  return errors;
}

export function validateSalesLines(
  lines: readonly Parameters<typeof validateSalesLine>[0][],
  type: Parameters<typeof validateSalesLine>[1],
  options: Parameters<typeof validateSalesLine>[2],
): Record<string, string> {
  return Object.fromEntries(
    lines.flatMap((line, index) =>
      Object.entries(validateSalesLine(line, type, options)).map(([field, message]) => [
        'lines.' + index + '.' + field,
        message,
      ]),
    ),
  );
}
