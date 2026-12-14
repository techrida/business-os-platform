import {
  ActivateAssetBodySchema,
  AssignAssetBodySchema,
  CreateAssetBodySchema,
  CreateAssetClassBodySchema,
  UpdateAssetBodySchema,
  UpdateAssetClassBodySchema,
} from '@bos/contracts';
import type {
  ActivateAssetBody,
  AssignAssetBody,
  CreateAssetBody,
  CreateAssetClassBody,
  UpdateAssetBody,
  UpdateAssetClassBody,
} from '@bos/contracts';
import { assetFailure } from './failure';
export const ASSET_STATUS_LABELS = {
  draft: 'Draft',
  active: 'In use',
  disposed: 'Disposed',
} as const;
export const HOLDER_KIND_LABELS = {
  employee: 'Person',
  department: 'Department',
  location: 'Place',
} as const;
export const METHOD_LABELS = {
  straight_line: 'Straight line',
  diminishing_balance: 'Diminishing balance',
  none: 'No depreciation',
} as const;
export type FormResult<T> = { ok: true; body: T } | { ok: false; errors: Record<string, string> };
export type ActionState =
  | { status: 'idle' }
  | { status: 'done' }
  | { status: 'invalid'; errors: Record<string, string> }
  | { status: 'error'; message: string };
const str = (f: FormData, k: string) => {
  const value = f.get(k);
  return typeof value === 'string' ? value.trim() : '';
};
function parsed<T>(
  schema: {
    safeParse(
      v: unknown,
    ):
      | { success: true; data: T }
      | { success: false; error: { issues: readonly { path: PropertyKey[]; message: string }[] } };
  },
  v: Record<string, unknown>,
  fallback: Record<string, string>,
): FormResult<T> {
  const p = schema.safeParse(v);
  if (p.success) return { ok: true, body: p.data };
  const errors: Record<string, string> = {};
  for (const i of p.error.issues) {
    const k = String(i.path[0] ?? 'form');
    errors[k] = fallback[k] ?? i.message;
  }
  return { ok: false, errors };
}
export function readAssetForm(f: FormData): FormResult<CreateAssetBody> {
  const v: Record<string, unknown> = {
    name: str(f, 'name'),
    assetClassId: str(f, 'assetClassId'),
    acquiredOn: str(f, 'acquiredOn'),
    cost: str(f, 'cost'),
    openingAccumulated: str(f, 'openingAccumulated') || '0',
  };
  for (const k of [
    'serialNo',
    'location',
    'costCenterId',
    'projectId',
    'purchaseOrderLineId',
    'receiptLineId',
    'receiptSerialId',
    'vendorBillLineId',
  ]) {
    const x = str(f, k);
    if (x) v[k] = x;
  }
  return parsed(CreateAssetBodySchema, v, {
    name: 'Enter a name',
    assetClassId: 'Choose a class',
    acquiredOn: 'Choose the date acquired',
    cost: 'Enter a cost above zero with at most two decimals',
    openingAccumulated: 'Enter an amount with at most two decimals',
  });
}
export function readEditForm(f: FormData): FormResult<UpdateAssetBody> {
  const asset: Record<string, unknown> = {};
  for (const k of [
    'name',
    'assetClassId',
    'acquiredOn',
    'cost',
    'serialNo',
    'location',
    'openingAccumulated',
  ]) {
    const x = str(f, k);
    if (x) asset[k] = x;
  }
  return parsed(
    UpdateAssetBodySchema,
    { expectedVersion: Number(str(f, 'expectedVersion')), asset },
    {
      name: 'Enter a name',
      assetClassId: 'Choose a class',
      acquiredOn: 'Choose the date acquired',
      cost: 'Enter a cost above zero with at most two decimals',
      expectedVersion: 'Reload the page and try again',
    },
  );
}
export function readActivateForm(f: FormData): FormResult<ActivateAssetBody> {
  return parsed(
    ActivateAssetBodySchema,
    { expectedVersion: Number(str(f, 'expectedVersion')), inServiceOn: str(f, 'inServiceOn') },
    { inServiceOn: 'Choose the date', expectedVersion: 'Reload the page and try again' },
  );
}
export function readAssignForm(f: FormData): FormResult<AssignAssetBody> {
  const v: Record<string, unknown> = {
    expectedVersion: Number(str(f, 'expectedVersion')),
    holderKind: str(f, 'holderKind'),
    fromDate: str(f, 'fromDate'),
  };
  for (const k of ['holderId', 'holderLabel', 'note']) if (str(f, k)) v[k] = str(f, k);
  return parsed(AssignAssetBodySchema, v, {
    holderId: 'Choose the holder',
    holderLabel: 'Name the place',
    fromDate: 'Choose the start date',
    expectedVersion: 'Reload the page and try again',
  });
}
export function ratePctToBp(text: string): number | null {
  if (!/^\d+(?:\.\d{1,2})?$/.test(text.trim())) return null;
  const n = Number(text);
  return Number.isFinite(n) && n <= 100 ? n * 100 : null;
}
export function readClassForm(f: FormData): FormResult<CreateAssetClassBody> {
  const method = str(f, 'method');
  const value: Record<string, unknown> = {
    name: str(f, 'name'),
    method,
    residualPct: str(f, 'residualPct') || '0',
  };
  if (method === 'straight_line') value.usefulLifeMonths = Number(str(f, 'usefulLifeMonths'));
  if (method === 'diminishing_balance') value.rateBp = ratePctToBp(str(f, 'ratePct'));
  return parsed(CreateAssetClassBodySchema, value, {
    name: 'Enter a name',
    method: 'Choose a method',
  });
}
export function readClassUpdateForm(f: FormData): FormResult<UpdateAssetClassBody> {
  const base = readClassForm(f);
  if (!base.ok) return base;
  return parsed(
    UpdateAssetClassBodySchema,
    { expectedVersion: Number(str(f, 'expectedVersion')), assetClass: base.body },
    { expectedVersion: 'Reload the page and try again' },
  );
}
export { assetFailure };
