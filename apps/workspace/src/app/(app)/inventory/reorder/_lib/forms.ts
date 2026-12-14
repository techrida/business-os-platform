import {
  PutReorderRuleBodySchema,
  RaiseReorderPurchaseRequestBodySchema,
  type PutReorderRuleBody,
  type RaiseReorderPurchaseRequestBody,
} from '@bos/contracts';

export type ReorderFieldErrors = Record<string, string>;
type Parsed<T> = { ok: true; body: T } | { ok: false; fieldErrors: ReorderFieldErrors };

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

function errorsOf(
  issues: readonly { path: PropertyKey[] }[],
  requiredMessages: Record<string, string>,
): ReorderFieldErrors {
  const errors: ReorderFieldErrors = {};
  for (const issue of issues) {
    const field = String(issue.path[0] ?? 'form');
    errors[field] ??= requiredMessages[field] ?? 'Check this field.';
  }
  return errors;
}

const RULE_MESSAGES: Record<string, string> = {
  itemId: 'Choose an item.',
  warehouseId: 'Choose a warehouse.',
  minQuantity: 'Enter a quantity of 0 or more.',
  reorderQuantity: 'Enter a quantity above 0.',
};

export function parseReorderRuleForm(form: FormData): Parsed<PutReorderRuleBody> {
  const expectedRaw = text(form, 'expectedVersion');
  const expectedVersion = expectedRaw === '' ? undefined : Number(expectedRaw);
  const preferredRaw = text(form, 'preferredVendorId');
  const body = {
    itemId: text(form, 'itemId'),
    warehouseId: text(form, 'warehouseId'),
    minQuantity: text(form, 'minQuantity'),
    reorderQuantity: text(form, 'reorderQuantity'),
    active: form.get('active') === 'on',
    ...(preferredRaw !== '' || expectedRaw !== ''
      ? { preferredVendorId: preferredRaw || null }
      : {}),
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
  };
  const parsed = PutReorderRuleBodySchema.safeParse(body);
  return parsed.success
    ? { ok: true, body: parsed.data }
    : { ok: false, fieldErrors: errorsOf(parsed.error.issues, RULE_MESSAGES) };
}

const RAISE_MESSAGES: Record<string, string> = {
  requiredBy: 'Choose a date.',
  departmentId: 'Choose a department.',
  costCenterId: 'Choose a cost centre.',
  budgetCode: 'Enter a budget code.',
  estimatedUnitPrice: 'Enter an amount with at most 2 decimals.',
};

export function parseRaiseRequestForm(form: FormData): Parsed<RaiseReorderPurchaseRequestBody> {
  const estimatedUnitPrice = text(form, 'estimatedUnitPrice');
  const body = {
    requestType: text(form, 'requestType'),
    departmentId: text(form, 'departmentId'),
    costCenterId: text(form, 'costCenterId'),
    budgetCode: text(form, 'budgetCode'),
    requiredBy: text(form, 'requiredBy'),
    currency: text(form, 'currency'),
    estimatedUnitPrice,
  };
  const parsed = RaiseReorderPurchaseRequestBodySchema.safeParse(body);
  if (!parsed.success)
    return { ok: false, fieldErrors: errorsOf(parsed.error.issues, RAISE_MESSAGES) };
  if (!/^\d+(?:\.\d{1,2})?$/.test(estimatedUnitPrice)) {
    return {
      ok: false,
      fieldErrors: { estimatedUnitPrice: RAISE_MESSAGES.estimatedUnitPrice! },
    };
  }
  return { ok: true, body: parsed.data };
}
