import type { SalesLineOptions } from '@bos/contracts';

export type LineText = { description: string; uom: string; hsCode?: string | null };
export type TextField = keyof LineText;

export function fillFromDefault(
  line: LineText,
  auto: Partial<LineText>,
  defaults: SalesLineOptions['defaults'],
  field: TextField,
  value: string,
  goods: boolean,
): Partial<LineText> {
  const keys = { description: 'title', hsCode: 'hsCode', uom: 'unit' } as const;
  const normalize = (text: string) =>
    field === 'hsCode' ? text.replace(/[. ]/g, '') : text.trim().toLowerCase();
  const match = defaults.find(
    (row) => row[keys[field]] && normalize(row[keys[field]]!) === normalize(value),
  );
  const patch: Partial<LineText> = { [field]: value };
  for (const target of ['description', 'hsCode', 'uom'] as const) {
    if (target === field || (target === 'hsCode' && !goods)) continue;
    if ((match && !line[target]) || (auto[target] !== undefined && line[target] === auto[target])) {
      patch[target] = match?.[keys[target]] ?? '';
    }
  }
  return patch;
}
