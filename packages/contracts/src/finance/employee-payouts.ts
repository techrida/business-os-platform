// Employee payouts (P7 unit F16). Routes: names/finance/api.md section 4.15.
import { z } from 'zod';

import { limitOffset } from '../list-query.js';
import { DecimalString } from '../money.js';
import { PaymentMethodSchema } from '../receivables.js';

const id = z.guid();
const text = (max: number) => z.string().trim().min(1).max(max);

export const EMPLOYEE_PAYABLE_KINDS = [
  'expense_reimbursement',
  'advance_disbursement',
  'advance_refund_due',
] as const;
export const EmployeePayableKindSchema = z.enum(EMPLOYEE_PAYABLE_KINDS);

export const EmployeePayableListQuerySchema = z.strictObject({
  kind: EmployeePayableKindSchema.optional(),
  employeeId: id.optional(),
  ...limitOffset(),
});
export type EmployeePayableListQuery = z.infer<typeof EmployeePayableListQuerySchema>;

export const EmployeePayableDtoSchema = z.strictObject({
  handoffId: id,
  kind: z.string(),
  sourceNumber: z.string(),
  employeeId: id,
  employeeName: z.string(),
  direction: z.enum(['pay', 'collect']),
  amountNpr: DecimalString,
  status: z.string(),
  payoutId: id.nullable(),
  bankLast4: z.string().nullable(),
  version: z.number().int(),
});
export type EmployeePayableDto = z.infer<typeof EmployeePayableDtoSchema>;

export const RecordEmployeePayoutBodySchema = z
  .strictObject({
    handoffIds: z.array(id).min(1).max(50),
    method: PaymentMethodSchema,
    fromBankAccountId: id,
    paidOn: z.iso.date(),
    bankReference: text(80).optional(),
    proofDocumentIds: z.array(id).max(5).optional(),
  })
  .refine((body) => new Set(body.handoffIds).size === body.handoffIds.length, {
    path: ['handoffIds'],
    message: 'Each item can be paid once in a payment',
  });
export type RecordEmployeePayoutBody = z.infer<typeof RecordEmployeePayoutBodySchema>;

/** Step 1 of a proof upload before the payout exists: the file is filed under the employee. */
export const EmployeePayoutProofFileBodySchema = z.strictObject({
  employeeId: id,
  filename: z.string().min(1).max(255),
  declaredMime: z.string().min(1).max(127),
  sizeBytes: z.number().int().positive(),
});
export type EmployeePayoutProofFileBody = z.infer<typeof EmployeePayoutProofFileBodySchema>;
