// Manual journals (P7 unit F10). Routes: names/finance/api.md section 4.8.
import { z } from 'zod';

import { GlAccountRefDtoSchema } from '../finance/common.js';
import { limitOffset } from '../list-query.js';
import { CurrencySchema, DecimalString, RateString } from '../money.js';
import { GlSideSchema } from '../posting/books.js';
import { PositiveDecimalString } from '../receivables.js';

export const MANUAL_JOURNAL_KINDS = ['adjustment', 'accrual', 'reclass', 'opening'] as const;
export const ManualJournalKindSchema = z.enum(MANUAL_JOURNAL_KINDS);
export type ManualJournalKind = z.infer<typeof ManualJournalKindSchema>;

export const MANUAL_JOURNAL_STATUSES = [
  'draft',
  'pending_approval',
  'posted',
  'rejected',
  'discarded',
  'reversed',
] as const;
export const ManualJournalStatusSchema = z.enum(MANUAL_JOURNAL_STATUSES);
export type ManualJournalStatus = z.infer<typeof ManualJournalStatusSchema>;

/** The series of manual journal numbers (names/finance/keys.md section 6). */
export const MANUAL_JOURNAL_SERIES = 'MJ';

const text = (max: number) => z.string().trim().min(1).max(max);
const ver = z.number().int().min(1);

function normalizedRate(rate: string): string {
  const point = rate.indexOf('.');
  if (point === -1) return rate;
  const integer = rate.slice(0, point);
  const fraction = rate.slice(point + 1).replace(/0+$/, '');
  return fraction === '' ? integer : `${integer}.${fraction}`;
}

export const ManualJournalListQuerySchema = z.strictObject({
  status: ManualJournalStatusSchema.optional(),
  kind: ManualJournalKindSchema.optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  ...limitOffset(),
});
export type ManualJournalListQuery = z.infer<typeof ManualJournalListQuerySchema>;

export const ManualJournalLineInputSchema = z.strictObject({
  glAccountId: z.guid(),
  side: GlSideSchema,
  currency: CurrencySchema,
  amount: PositiveDecimalString,
  fxRate: RateString,
  customerPartyId: z.guid().optional(),
  vendorPartyId: z.guid().optional(),
  projectId: z.guid().optional(),
  costCenterId: z.guid().optional(),
  departmentId: z.guid().optional(),
  memo: z.string().max(300).optional(),
});
export type ManualJournalLineInput = z.infer<typeof ManualJournalLineInputSchema>;

export const CreateManualJournalBodySchema = z
  .strictObject({
    kind: ManualJournalKindSchema,
    accountingDate: z.iso.date(),
    memo: text(500),
    autoReverseOn: z.iso.date().optional(),
    lines: z.array(ManualJournalLineInputSchema).min(2).max(200),
  })
  .superRefine((body, ctx) =>
    manualJournalBodyIssues(body).forEach((issue) => ctx.addIssue(issue)),
  );
export type CreateManualJournalBody = z.infer<typeof CreateManualJournalBodySchema>;

export const UpdateManualJournalBodySchema = z.strictObject({
  expectedVersion: ver,
  journal: CreateManualJournalBodySchema,
});
export type UpdateManualJournalBody = z.infer<typeof UpdateManualJournalBodySchema>;

export const ReverseManualJournalBodySchema = z.strictObject({
  expectedVersion: ver,
  accountingDate: z.iso.date(),
  reason: text(500),
});
export type ReverseManualJournalBody = z.infer<typeof ReverseManualJournalBodySchema>;

export const ManualJournalDtoSchema = z.strictObject({
  id: z.guid(),
  number: z.string().nullable(),
  seq: z.number().int().nullable(),
  fiscalYear: z.string().nullable(),
  kind: ManualJournalKindSchema,
  accountingDate: z.iso.date(),
  memo: z.string(),
  status: ManualJournalStatusSchema,
  reversesManualJournalId: z.guid().nullable(),
  autoReverseOn: z.iso.date().nullable(),
  approvalRequestId: z.guid().nullable(),
  preparedBy: z.guid(),
  totalNpr: DecimalString.nullable(),
  submittedAt: z.iso.datetime({ offset: true }).nullable(),
  postedAt: z.iso.datetime({ offset: true }).nullable(),
  version: z.number().int(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  preparedByName: z.string(),
  journalId: z.guid().nullable(),
  /** The journal that reverses this one while that reversal is not rejected or discarded. */
  reversedByManualJournalId: z.guid().nullable(),
});
export type ManualJournalDto = z.infer<typeof ManualJournalDtoSchema>;

export const ManualJournalLineDtoSchema = z.strictObject({
  id: z.guid(),
  manualJournalId: z.guid(),
  lineNo: z.number().int(),
  glAccountId: z.guid(),
  side: GlSideSchema,
  currency: CurrencySchema,
  amount: DecimalString,
  fxRate: RateString,
  amountNpr: DecimalString,
  customerPartyId: z.guid().nullable(),
  customerPartyKind: z.string().nullable(),
  vendorPartyId: z.guid().nullable(),
  vendorPartyKind: z.string().nullable(),
  projectId: z.guid().nullable(),
  costCenterId: z.guid().nullable(),
  departmentId: z.guid().nullable(),
  memo: z.string().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  account: GlAccountRefDtoSchema,
  partyName: z.string().nullable(),
});
export type ManualJournalLineDto = z.infer<typeof ManualJournalLineDtoSchema>;

export const ManualJournalDetailDtoSchema = ManualJournalDtoSchema.extend({
  lines: z.array(ManualJournalLineDtoSchema),
  attachmentDocumentIds: z.array(z.guid()),
  totalDebitNpr: DecimalString,
  totalCreditNpr: DecimalString,
});
export type ManualJournalDetailDto = z.infer<typeof ManualJournalDetailDtoSchema>;

/** The cross-line rules of a manual journal body (400 through parseOr400). */
export function manualJournalBodyIssues(body: {
  kind: ManualJournalKind;
  accountingDate: string;
  autoReverseOn?: string | undefined;
  lines: readonly ManualJournalLineInput[];
}): { code: 'custom'; path: (string | number)[]; message: string }[] {
  const issues: { code: 'custom'; path: (string | number)[]; message: string }[] = [];
  if (body.kind === 'opening') {
    issues.push({
      code: 'custom',
      path: ['kind'],
      message: 'Opening journals are entered on the Opening balances page',
    });
  }

  body.lines.forEach((line, index) => {
    if (line.customerPartyId !== undefined && line.vendorPartyId !== undefined) {
      issues.push({
        code: 'custom',
        path: ['lines', index, 'vendorPartyId'],
        message: 'A line names a customer or a vendor, not both',
      });
    }
    if (line.currency === 'NPR' && normalizedRate(line.fxRate) !== '1') {
      issues.push({
        code: 'custom',
        path: ['lines', index, 'fxRate'],
        message: 'An NPR line has the rate 1',
      });
    }
  });

  if (new Set(body.lines.map((line) => line.currency)).size > 1) {
    issues.push({
      code: 'custom',
      path: ['lines'],
      message: 'All lines of one journal use one currency',
    });
  }
  const normalizedRates = body.lines.map((line) => normalizedRate(line.fxRate));
  if (new Set(normalizedRates).size > 1) {
    issues.push({
      code: 'custom',
      path: ['lines'],
      message: 'All lines of one journal use one exchange rate',
    });
  }

  const parties = new Set<string>();
  for (const line of body.lines) {
    if (line.customerPartyId !== undefined) parties.add(`customer:${line.customerPartyId}`);
    if (line.vendorPartyId !== undefined) parties.add(`vendor:${line.vendorPartyId}`);
  }
  if (parties.size > 1) {
    issues.push({
      code: 'custom',
      path: ['lines'],
      message: 'One journal names at most one customer or vendor',
    });
  }
  if (body.autoReverseOn !== undefined && body.autoReverseOn <= body.accountingDate) {
    issues.push({
      code: 'custom',
      path: ['autoReverseOn'],
      message: 'The reversal date must be after the journal date',
    });
  }
  return issues;
}
