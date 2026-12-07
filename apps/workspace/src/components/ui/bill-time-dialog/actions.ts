'use server';

import {
  DraftFromTimeResultSchema,
  DraftInvoiceFromTimeBodySchema,
  type BillableTimeDto,
} from '@bos/contracts';
import { redirect } from 'next/navigation';
import { keyOf } from '@/components/p2/crm/idempotency';
import { apiCodeOf, apiDetailOf } from '@/lib/api-code';
import { ApiError, apiFetch } from '@/lib/api';
import { describeBillingFailure, getBillableTime, keyAfterFailure } from '@/lib/api-billing';
import { requireStaffSession } from '@/lib/bff';

export interface BillTimeLoadState {
  data?: BillableTimeDto;
  error?: string;
}
export async function loadBillableTimeAction(
  projectId: string,
  to: string,
): Promise<BillTimeLoadState> {
  const session = await requireStaffSession(`/projects/${projectId}`);
  try {
    return { data: await getBillableTime(session, projectId, to) };
  } catch (err) {
    return {
      error:
        apiCodeOf(err) === 'not_a_time_material_order'
          ? 'This order is not billed by time.'
          : describeBillingFailure(err).message,
    };
  }
}
export interface BillTimeDraftState {
  key: string;
  error?: string;
  shortBy?: string;
  invoiceId?: string;
}
export async function draftFromTimeAction(
  _prev: BillTimeDraftState,
  form: FormData,
): Promise<BillTimeDraftState> {
  const key = keyOf(form);
  const parsed = DraftInvoiceFromTimeBodySchema.safeParse({
    salesOrderId: form.get('salesOrderId'),
    periodEnd: form.get('periodEnd'),
    excludedEntryIds: form.getAll('excludedEntryIds'),
  });
  if (!parsed.success)
    return { key, error: 'Check the period end and selected hours, then try again.' };
  const session = await requireStaffSession(`/sales-orders/${parsed.data.salesOrderId}`);
  let invoiceId: string;
  try {
    const res = await apiFetch(session, '/v1/invoices/drafts/from-time', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify(parsed.data),
    });
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, 'Could not draft invoice', body);
    invoiceId = DraftFromTimeResultSchema.parse(body).invoiceId;
  } catch (err) {
    const next = keyAfterFailure(err, key);
    switch (apiCodeOf(err)) {
      case 'time_budget_exceeded': {
        const shortBy = apiDetailOf(err, 'shortBy');
        if (typeof shortBy === 'string') return { key: next, shortBy };
        break;
      }
      case 'no_billable_time':
        return { key: next, error: 'There is no time to bill for this period.' };
      case 'time_entry_already_billed':
        return {
          key: next,
          error: 'Some of this time is already on an invoice. Load the hours again.',
        };
      default:
        break;
    }
    return { key: next, error: describeBillingFailure(err).message };
  }
  redirect(`/invoices/${invoiceId}`);
}
