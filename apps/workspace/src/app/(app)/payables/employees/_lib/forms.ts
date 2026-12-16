import { RecordEmployeePayoutBodySchema, type RecordEmployeePayoutBody } from '@bos/contracts';

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

export function readEmployeePaymentForm(
  form: FormData,
): { ok: true; body: RecordEmployeePayoutBody } | { ok: false; errors: Record<string, string> } {
  const handoffIds = form
    .getAll('handoffIds')
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.trim())
    .filter(Boolean);
  const method = text(form, 'method');
  const fromBankAccountId = text(form, 'fromBankAccountId');
  const paidOn = text(form, 'paidOn');
  const bankReference = text(form, 'bankReference');
  const proofDocumentIds = form
    .getAll('proofDocumentIds')
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.trim())
    .filter(Boolean);

  const errors: Record<string, string> = {};
  if (handoffIds.length === 0) errors['handoffIds'] = 'Choose at least one item.';
  if (paidOn === '') errors['paidOn'] = 'Enter the date the money was paid.';
  if (fromBankAccountId === '') errors['fromBankAccountId'] = 'Choose the account.';
  if (bankReference.length > 80)
    errors['bankReference'] = 'The reference is at most 80 characters.';
  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const parsed = RecordEmployeePayoutBodySchema.safeParse({
    handoffIds,
    method,
    fromBankAccountId,
    paidOn,
    ...(bankReference === '' ? {} : { bankReference }),
    ...(proofDocumentIds.length === 0 ? {} : { proofDocumentIds }),
  });
  if (parsed.success) return { ok: true, body: parsed.data };

  for (const issue of parsed.error.issues) {
    const field = issue.path[0];
    if (typeof field !== 'string') continue;
    errors[field] ??=
      field === 'handoffIds'
        ? 'Choose valid payment items.'
        : field === 'paidOn'
          ? 'Enter the date the money was paid.'
          : field === 'fromBankAccountId'
            ? 'Choose the account.'
            : field === 'bankReference'
              ? 'The reference is at most 80 characters.'
              : 'Check this field.';
  }
  return { ok: false, errors };
}
