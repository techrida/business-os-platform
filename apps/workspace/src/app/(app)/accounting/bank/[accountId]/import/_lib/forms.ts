import {
  BankImportDateFormatSchema,
  ImportBankStatementBodySchema,
  SaveBankImportProfileBodySchema,
  type ImportBankStatementBody,
  type SaveBankImportProfileBody,
} from '@bos/contracts';

type Failed = { ok: false; errors: Record<string, string> };

const text = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
};

const COLUMN_ERROR = 'Enter a column number from 1.';
const AMOUNT_ERROR = 'Enter an amount like 12500.00.';

function readColumn(
  form: FormData,
  name: string,
  required: boolean,
  errors: Record<string, string>,
): number | undefined {
  const raw = text(form, name);
  if (raw === '') {
    if (required) errors[name] = COLUMN_ERROR;
    return undefined;
  }
  if (!/^\d+$/.test(raw)) {
    errors[name] = COLUMN_ERROR;
    return undefined;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 100) {
    errors[name] = COLUMN_ERROR;
    return undefined;
  }
  return value - 1;
}

export function readColumnMappingForm(
  form: FormData,
): { ok: true; body: SaveBankImportProfileBody } | Failed {
  const errors: Record<string, string> = {};
  const amountStyleRaw = text(form, 'amountStyle');
  const amountStyle =
    amountStyleRaw === ''
      ? 'two_columns'
      : amountStyleRaw === 'signed' || amountStyleRaw === 'two_columns'
        ? amountStyleRaw
        : undefined;
  if (amountStyle === undefined) errors.amountStyle = 'Choose how amounts are written.';
  const twoColumns = amountStyle === 'two_columns';
  const signed = amountStyle === 'signed';

  const txnDate = readColumn(form, 'txnDate', true, errors);
  const description = readColumn(form, 'description', true, errors);
  const valueDate = readColumn(form, 'valueDate', false, errors);
  const reference = readColumn(form, 'reference', false, errors);
  const debit = readColumn(form, 'debit', twoColumns, errors);
  const credit = readColumn(form, 'credit', twoColumns, errors);
  const amount = readColumn(form, 'amount', signed, errors);
  const balance = readColumn(form, 'balance', false, errors);

  const dateFormat = BankImportDateFormatSchema.safeParse(text(form, 'dateFormat'));
  if (!dateFormat.success) errors.dateFormat = 'Choose the date format.';

  const headerRaw = text(form, 'headerRows');
  const headerRows = headerRaw === '' ? 1 : Number(headerRaw);
  if (
    !/^\d+$/.test(headerRaw === '' ? '1' : headerRaw) ||
    !Number.isInteger(headerRows) ||
    headerRows < 0 ||
    headerRows > 20
  ) {
    errors.headerRows = 'Enter a whole number of header rows from 0 to 20.';
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const columnMap: Record<string, number> = {
    txnDate: txnDate!,
    description: description!,
  };
  if (valueDate !== undefined) columnMap.valueDate = valueDate;
  if (reference !== undefined) columnMap.reference = reference;
  if (debit !== undefined) columnMap.debit = debit;
  if (credit !== undefined) columnMap.credit = credit;
  if (amount !== undefined) columnMap.amount = amount;
  if (balance !== undefined) columnMap.balance = balance;

  const parsed = SaveBankImportProfileBodySchema.safeParse({
    columnMap,
    dateFormat: text(form, 'dateFormat'),
    amountStyle,
    headerRows,
  });
  if (!parsed.success) {
    const mapped: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.length > 0 ? String(issue.path[0]) : 'columnMap';
      if (mapped[key] === undefined) mapped[key] = issue.message;
    }
    return { ok: false, errors: mapped };
  }
  return { ok: true, body: parsed.data };
}

export function readImportForm(
  form: FormData,
): { ok: true; id: string; body: ImportBankStatementBody } | Failed {
  const errors: Record<string, string> = {};
  const id = text(form, 'statementId') || text(form, 'id');
  const versionRaw = text(form, 'expectedVersion');
  const expectedVersion = /^\d+$/.test(versionRaw) ? Number(versionRaw) : NaN;
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1)
    errors.expectedVersion = 'This form is out of date.';

  const opening = text(form, 'openingBalance');
  const closing = text(form, 'closingBalance');
  const money = /^-?\d{1,16}(?:\.\d{1,2})?$/;
  if (opening !== '' && !money.test(opening)) errors.openingBalance = AMOUNT_ERROR;
  if (closing !== '' && !money.test(closing)) errors.closingBalance = AMOUNT_ERROR;

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  const body: ImportBankStatementBody = {
    expectedVersion,
    ...(opening !== '' ? { openingBalance: opening } : {}),
    ...(closing !== '' ? { closingBalance: closing } : {}),
  };
  const parsed = ImportBankStatementBodySchema.safeParse(body);
  if (!parsed.success) {
    return { ok: false, errors: { expectedVersion: 'This form is out of date.' } };
  }
  return { ok: true, id, body: parsed.data };
}
