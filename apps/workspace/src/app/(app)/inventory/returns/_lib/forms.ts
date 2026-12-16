import { CreateCustomerReturnBodySchema, type CreateCustomerReturnBody } from '@bos/contracts';

/**
 * Pure helper for the customer return form (unit S34 9d). The form posts `deliveryOrderId`,
 * `reason`, each non-serial line's `lines.<lineId>.quantity`, and each ticked serial of a serial
 * line as `lines.<lineId>.serialIds`. A serial line takes its quantity from the number of ticks.
 */

export type ReturnFieldErrors = Record<string, string>;

export type ParsedCustomerReturn =
  { ok: true; body: CreateCustomerReturnBody } | { ok: false; fieldErrors: ReturnFieldErrors };

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

const ZERO = /^0+(?:\.0+)?$/;

export function parseCustomerReturnForm(form: FormData): ParsedCustomerReturn {
  const deliveryOrderId = text(form, 'deliveryOrderId').trim();
  const reason = text(form, 'reason').trim();
  const lineIds: string[] = [];
  for (const name of form.keys()) {
    const match = /^lines\.([^.]+)\.(quantity|serialIds)$/.exec(name);
    if (match?.[1] === undefined) continue;
    if (!lineIds.includes(match[1])) lineIds.push(match[1]);
  }
  const lines = lineIds.flatMap((lineId) => {
    const serialIds = form
      .getAll(`lines.${lineId}.serialIds`)
      .filter((value): value is string => typeof value === 'string' && value !== '');
    if (serialIds.length > 0) {
      return [
        {
          deliveryOrderLineId: lineId,
          quantity: String(serialIds.length),
          serialIds,
        },
      ];
    }
    const quantity = text(form, `lines.${lineId}.quantity`).trim();
    if (quantity === '' || ZERO.test(quantity)) return [];
    return [{ deliveryOrderLineId: lineId, quantity }];
  });

  const parsed = CreateCustomerReturnBodySchema.safeParse({ deliveryOrderId, reason, lines });
  if (parsed.success) return { ok: true, body: parsed.data };

  const fieldErrors: ReturnFieldErrors = {};
  for (const issue of parsed.error.issues) {
    const [head, index, field] = issue.path;
    if (head === 'reason') {
      fieldErrors['reason'] ??= 'Enter the reason.';
    } else if (head === 'deliveryOrderId') {
      fieldErrors['deliveryOrderId'] ??= 'Choose a delivery order.';
    } else if (head === 'lines') {
      if (typeof index !== 'number') {
        fieldErrors['lines'] ??= 'Choose at least one line to return.';
      } else {
        const line = lines[index];
        const key = line === undefined ? 'lines' : `lines.${line.deliveryOrderLineId}`;
        fieldErrors[key] ??= 'Enter a quantity above zero with at most 4 decimals.';
      }
    } else if (typeof head === 'string') {
      fieldErrors[head] ??= issue.message;
    }
  }
  if (Object.keys(fieldErrors).length === 0) {
    fieldErrors['form'] = 'Check the form and try again.';
  }
  return { ok: false, fieldErrors };
}
