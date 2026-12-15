// Bank statement import (P7 unit F18). Routes: names/finance/api.md section 4.17.
import { z } from 'zod';

import { limitOffset } from '../list-query.js';
import { DecimalString } from '../money.js';

const id = z.guid();
const ver = z.number().int().min(1);
const col = z.number().int().min(0).max(99);

export const BANK_IMPORT_AMOUNT_STYLES = ['two_columns', 'signed'] as const;
export const BankImportAmountStyleSchema = z.enum(BANK_IMPORT_AMOUNT_STYLES);
export const BANK_IMPORT_DATE_FORMATS = [
  'YYYY-MM-DD',
  'DD/MM/YYYY',
  'MM/DD/YYYY',
  'DD-MMM-YYYY',
] as const;
export const BankImportDateFormatSchema = z.enum(BANK_IMPORT_DATE_FORMATS);
export type BankImportDateFormat = z.infer<typeof BankImportDateFormatSchema>;
export const BANK_STATEMENT_STATUSES = ['previewed', 'imported', 'discarded', 'expired'] as const;
export const BankStatementStatusSchema = z.enum(BANK_STATEMENT_STATUSES);
export const BANK_STATEMENT_LINE_MATCH_STATES = ['unmatched', 'matched', 'excluded'] as const;

/** Largest statement file, in bytes. */
export const BANK_STATEMENT_MAX_BYTES = 5 * 1024 * 1024;
/** Most data lines in one statement file. */
export const BANK_STATEMENT_MAX_LINES = 5000;

export const BankColumnMapSchema = z
  .strictObject({
    txnDate: col,
    valueDate: col.optional(),
    description: col,
    reference: col.optional(),
    debit: col.optional(),
    credit: col.optional(),
    amount: col.optional(),
    balance: col.optional(),
  })
  .superRefine((m, ctx) => {
    const used = Object.values(m);
    if (new Set(used).size !== used.length)
      ctx.addIssue({ code: 'custom', path: [], message: 'Each column can be used once' });
  });
export type BankColumnMap = z.infer<typeof BankColumnMapSchema>;

export const SaveBankImportProfileBodySchema = z
  .strictObject({
    columnMap: BankColumnMapSchema,
    dateFormat: BankImportDateFormatSchema,
    amountStyle: BankImportAmountStyleSchema,
    headerRows: z.number().int().min(0).max(20),
  })
  .superRefine((b, ctx) => {
    const m = b.columnMap;
    if (
      b.amountStyle === 'two_columns' &&
      (m.debit === undefined || m.credit === undefined || m.amount !== undefined)
    )
      ctx.addIssue({
        code: 'custom',
        path: ['columnMap'],
        message: 'Choose a money-out and a money-in column',
      });
    if (
      b.amountStyle === 'signed' &&
      (m.amount === undefined || m.debit !== undefined || m.credit !== undefined)
    )
      ctx.addIssue({
        code: 'custom',
        path: ['columnMap'],
        message: 'Choose one amount column',
      });
  });
export type SaveBankImportProfileBody = z.infer<typeof SaveBankImportProfileBodySchema>;

export const BankImportProfileDtoSchema = z.strictObject({
  id,
  bankAccountId: id,
  columnMap: BankColumnMapSchema,
  dateFormat: z.string(),
  amountStyle: BankImportAmountStyleSchema,
  headerRows: z.number().int(),
  version: z.number().int(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type BankImportProfileDto = z.infer<typeof BankImportProfileDtoSchema>;

export const PreviewBankStatementQuerySchema = z.strictObject({
  bankAccountId: id,
  filename: z.string().trim().min(1).max(200),
});

export const BankStatementPreviewRowSchema = z.strictObject({
  line: z.number().int(),
  txnDate: z.string().nullable(),
  valueDate: z.string().nullable(),
  description: z.string(),
  reference: z.string().nullable(),
  debit: z.string(),
  credit: z.string(),
  balance: z.string().nullable(),
  dedupeHash: z.string(),
  status: z.enum(['new', 'duplicate', 'error']),
  errors: z.array(z.string()),
});
export type BankStatementPreviewRow = z.infer<typeof BankStatementPreviewRowSchema>;

export const BankStatementListQuerySchema = z.strictObject({
  bankAccountId: id.optional(),
  status: BankStatementStatusSchema.optional(),
  ...limitOffset(),
});
export type BankStatementListQuery = z.infer<typeof BankStatementListQuerySchema>;

export const BankStatementDtoSchema = z.strictObject({
  id,
  bankAccountId: id,
  fromDate: z.iso.date(),
  toDate: z.iso.date(),
  openingBalance: DecimalString.nullable(),
  closingBalance: DecimalString.nullable(),
  documentId: id,
  fileName: z.string(),
  status: BankStatementStatusSchema,
  rowCount: z.number().int(),
  duplicateCount: z.number().int(),
  createdBy: id,
  importedBy: id.nullable(),
  importedAt: z.iso.datetime({ offset: true }).nullable(),
  version: z.number().int(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type BankStatementDto = z.infer<typeof BankStatementDtoSchema>;

export const BankStatementLineDtoSchema = z.strictObject({
  id,
  statementId: id,
  bankAccountId: id,
  lineNo: z.number().int(),
  txnDate: z.iso.date(),
  valueDate: z.iso.date().nullable(),
  description: z.string(),
  reference: z.string().nullable(),
  debit: DecimalString,
  credit: DecimalString,
  balance: DecimalString.nullable(),
  dedupeHash: z.string(),
  matchState: z.enum(BANK_STATEMENT_LINE_MATCH_STATES),
  excludedReason: z.string().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type BankStatementLineDto = z.infer<typeof BankStatementLineDtoSchema>;

export const BankStatementDetailDtoSchema = BankStatementDtoSchema.extend({
  rows: z.array(BankStatementPreviewRowSchema),
  lines: z.array(BankStatementLineDtoSchema),
  errorCount: z.number().int(),
});
export type BankStatementDetailDto = z.infer<typeof BankStatementDetailDtoSchema>;

export const ImportBankStatementBodySchema = z.strictObject({
  expectedVersion: ver,
  openingBalance: DecimalString.optional(),
  closingBalance: DecimalString.optional(),
});
export type ImportBankStatementBody = z.infer<typeof ImportBankStatementBodySchema>;
