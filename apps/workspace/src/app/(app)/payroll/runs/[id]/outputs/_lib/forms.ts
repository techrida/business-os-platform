import {
  CreatePayrollPayoutBatchBodySchema,
  type CreatePayrollPayoutBatchBody,
} from '@bos/contracts';

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

export function readBatchForm(
  form: FormData,
):
  { ok: true; body: CreatePayrollPayoutBatchBody } | { ok: false; errors: Record<string, string> } {
  const fromBankAccountId = text(form, 'fromBankAccountId');
  const paidOn = text(form, 'paidOn');
  const expectedVersionRaw = text(form, 'expectedVersion');
  const expectedVersion = Number(expectedVersionRaw);
  const parsed = CreatePayrollPayoutBatchBodySchema.safeParse({
    fromBankAccountId,
    paidOn,
    expectedVersion,
  });
  if (parsed.success) return { ok: true, body: parsed.data };

  const errors: Record<string, string> = {};
  if (fromBankAccountId === '') errors.fromBankAccountId = 'Choose the account.';
  if (paidOn === '') errors.paidOn = 'Enter the payment date.';
  if (expectedVersionRaw === '' || !Number.isInteger(expectedVersion) || expectedVersion < 1) {
    errors.expectedVersion = 'This form is out of date.';
  }
  for (const issue of parsed.error.issues) {
    const field = issue.path[0];
    if (typeof field !== 'string') continue;
    if (errors[field] !== undefined) continue;
    errors[field] =
      field === 'fromBankAccountId'
        ? 'Choose the account.'
        : field === 'paidOn'
          ? 'Enter the payment date.'
          : field === 'expectedVersion'
            ? 'This form is out of date.'
            : 'Check this field.';
  }
  return { ok: false, errors };
}
