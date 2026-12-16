import {
  FileTaxReturnBodySchema,
  RecordTaxPaymentBodySchema,
  type FileTaxReturnBody,
  type RecordTaxPaymentBody,
  type TaxReturnStatus,
} from '@bos/contracts';

import type { BadgeTone } from '../../../procurement/orders/_lib/model';

export const RETURN_STATUS: Record<TaxReturnStatus, { text: string; tone: BadgeTone }> = {
  draft: { text: 'Draft', tone: 'neutral' },
  prepared: { text: 'Prepared', tone: 'info' },
  filed: { text: 'Filed', tone: 'success' },
  amended: { text: 'Amended', tone: 'neutral' },
};

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

export function readFileReturnForm(
  form: FormData,
): { ok: true; body: FileTaxReturnBody } | { ok: false; errors: Record<string, string> } {
  const parsed = FileTaxReturnBodySchema.safeParse({
    expectedVersion: Number(form.get('expectedVersion')),
    filedOn: text(form, 'filedOn'),
    filingReference: text(form, 'filingReference'),
    proofDocumentId: text(form, 'proofDocumentId'),
  });
  if (parsed.success) return { ok: true, body: parsed.data };
  const errors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const field = issue.path[0];
    if (field === 'filedOn') errors['filedOn'] = 'Enter the filing date.';
    else if (field === 'filingReference')
      errors['filingReference'] = 'Enter the filing reference (at most 80 characters).';
    else if (field === 'proofDocumentId') errors['proofDocumentId'] = 'Attach the filing proof.';
    else if (typeof field === 'string') errors[field] ??= 'Check this field.';
  }
  return { ok: false, errors };
}

export function readTaxPaymentForm(
  form: FormData,
): { ok: true; body: RecordTaxPaymentBody } | { ok: false; errors: Record<string, string> } {
  const periodId = text(form, 'periodId');
  const voucherReference = text(form, 'voucherReference');
  const lines: RecordTaxPaymentBody['lines'] = [];
  for (const kind of ['vat', 'tds'] as const) {
    const amount = text(form, `amount.${kind}`);
    if (amount === '') continue;
    lines.push({
      kind,
      fiscalPeriodId: periodId,
      amount,
      ...(voucherReference === '' ? {} : { voucherReference }),
    });
  }
  const account = text(form, 'account');
  const proofs = form
    .getAll('proofDocumentIds')
    .filter((value): value is string => typeof value === 'string' && value !== '');
  const bankReference = text(form, 'bankReference');
  const body: Record<string, unknown> = {
    lines,
    method: text(form, 'method'),
    paidOn: text(form, 'paidOn'),
    ...(bankReference === '' ? {} : { bankReference }),
    ...(proofs.length === 0 ? {} : { proofDocumentIds: proofs }),
  };
  if (account.startsWith('bank:')) body['fromBankAccountId'] = account.slice('bank:'.length);
  else if (account.startsWith('cash:')) body['fromCashAccountId'] = account.slice('cash:'.length);
  const parsed = RecordTaxPaymentBodySchema.safeParse(body);
  const errors: Record<string, string> = {};
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = issue.path[0];
      if (field === 'lines') errors['lines'] = 'Enter an amount for VAT or TDS.';
      else if (field === 'fromBankAccountId' || field === 'fromCashAccountId')
        errors['fromBankAccountId'] = 'Choose the account the money left from.';
      else if (field === 'paidOn') errors['paidOn'] = 'Enter the date the money was paid.';
      else if (typeof field === 'string') errors[field] ??= 'Check this field.';
    }
  }
  if (proofs.length === 0) errors['proofDocumentIds'] = 'Attach the payment proof.';
  if (!parsed.success || proofs.length === 0) return { ok: false, errors };
  return { ok: true, body: parsed.data };
}
