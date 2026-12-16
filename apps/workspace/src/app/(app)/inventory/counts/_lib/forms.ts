import {
  CreateStockCountBodySchema,
  PutStockCountLinesBodySchema,
  type CreateStockCountBody,
  type PutStockCountLinesBody,
} from '@bos/contracts';

export type ParsedCountForm =
  { ok: true; body: CreateStockCountBody } | { ok: false; error: string };

export type ParsedCountLinesForm =
  { ok: true; body: PutStockCountLinesBody } | { ok: false; error: string };

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

export function parseCountForm(form: FormData): ParsedCountForm {
  const warehouseId = text(form, 'warehouseId');
  const kind = text(form, 'scopeKind');
  const blind = form.get('blind') === '1';
  const scope =
    kind === 'all'
      ? { kind }
      : kind === 'locations'
        ? {
            kind,
            locationIds: form
              .getAll('locationIds')
              .filter((value): value is string => typeof value === 'string')
              .map((value) => value.trim())
              .filter(Boolean),
          }
        : kind === 'categories'
          ? {
              kind,
              categoryIds: form
                .getAll('categoryIds')
                .filter((value): value is string => typeof value === 'string')
                .map((value) => value.trim())
                .filter(Boolean),
            }
          : null;
  const parsed = CreateStockCountBodySchema.safeParse({ warehouseId, scope, blind });
  return parsed.success
    ? { ok: true, body: parsed.data }
    : { ok: false, error: 'Choose a warehouse and a valid count scope.' };
}

export function parseCountLinesForm(form: FormData): ParsedCountLinesForm {
  const indexes = new Set<number>();
  for (const name of form.keys()) {
    const match = /^lines\.(\d{1,3})\./.exec(name);
    if (match?.[1] !== undefined) indexes.add(Number(match[1]));
  }

  const lines = [...indexes]
    .sort((a, b) => a - b)
    .map((index) => {
      const lineId = text(form, `lines.${index}.lineId`);
      const enteredQuantity = text(form, `lines.${index}.countedQuantity`);
      const serialNos = form
        .getAll(`lines.${index}.serialNos`)
        .flatMap((value) => (typeof value === 'string' ? value.split(/\r?\n/) : []))
        .map((serialNo) => serialNo.trim())
        .filter(Boolean);
      const countedQuantity =
        enteredQuantity || (serialNos.length > 0 ? String(serialNos.length) : undefined);
      return {
        lineId,
        ...(countedQuantity === undefined ? {} : { countedQuantity }),
        ...(serialNos.length > 0 ? { serialNos } : {}),
      };
    });

  const parsed = PutStockCountLinesBodySchema.safeParse({ lines });
  return parsed.success
    ? { ok: true, body: parsed.data }
    : { ok: false, error: 'Enter a count for every line before you save.' };
}
