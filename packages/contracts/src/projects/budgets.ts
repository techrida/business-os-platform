// Project budgets (US-208, D-P5-09, D-P5-10): a baseline and numbered revisions. An approved version is never
// overwritten; a change is a new revision. Management approves every version, and the Founder too above NPR
// 1,000,000 equivalent (the `project_budget` workflow).
import { z } from 'zod';

import { CurrencySchema, DecimalString } from '../money.js';
import {
  allDecimals,
  approvalBandOf,
  compareDecimal,
  decimalToHundredths,
  P5ExpectedVersionSchema,
  P5ReasonSchema,
  type P5ApprovalBand,
  p5DateTime,
  p5Id,
} from './common.js';

export const BUDGET_KINDS = ['baseline', 'revision'] as const;
export const BudgetKindSchema = z.enum(BUDGET_KINDS);
export type BudgetKind = z.infer<typeof BudgetKindSchema>;

export const BUDGET_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'rejected',
  'superseded',
] as const;
export const BudgetStatusSchema = z.enum(BUDGET_STATUSES);
export type BudgetStatus = z.infer<typeof BudgetStatusSchema>;

export const BUDGET_LINE_CATEGORIES = [
  'labour',
  'materials',
  'subcontract',
  'travel',
  'contingency',
  'other',
] as const;
export const BudgetLineCategorySchema = z.enum(BUDGET_LINE_CATEGORIES);
export type BudgetLineCategory = z.infer<typeof BudgetLineCategorySchema>;

/** One budget line, in the budget's currency with its NPR equivalent. Amounts are never negative. */
export const ProjectBudgetLineSchema = z
  .strictObject({
    category: BudgetLineCategorySchema,
    description: z.string().trim().min(1).max(500),
    amount: DecimalString,
    nprEquivalent: DecimalString,
  })
  .refine((l) => !l.amount.startsWith('-') && !l.nprEquivalent.startsWith('-'), {
    path: ['amount'],
    message: 'A budget line cannot be negative',
  });
export type ProjectBudgetLine = z.infer<typeof ProjectBudgetLineSchema>;

/** The sum of decimal strings, exactly, as a two-place decimal string. */
function sumDecimals(values: readonly string[]): string {
  const total = values.reduce((acc, v) => acc + decimalToHundredths(v), 0n);
  const negative = total < 0n;
  const abs = negative ? -total : total;
  return `${negative ? '-' : ''}${(abs / 100n).toString()}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/**
 * A budget version as written: its lines, and totals that must equal the sum of the lines, in the budget currency
 * and in NPR (the NPR total is what the approval threshold compares). An NPR budget's lines carry their own amount
 * as the NPR equivalent.
 */
export const ProjectBudgetDraftSchema = z
  .strictObject({
    currency: CurrencySchema,
    lines: z.array(ProjectBudgetLineSchema).min(1),
    total: DecimalString,
    totalNpr: DecimalString,
  })
  .superRefine((b, ctx) => {
    // A malformed amount already failed its field; summing it would throw.
    if (
      !allDecimals([b.total, b.totalNpr, ...b.lines.flatMap((l) => [l.amount, l.nprEquivalent])])
    ) {
      return;
    }
    if (compareDecimal(sumDecimals(b.lines.map((l) => l.amount)), b.total) !== 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['total'],
        message: 'The total must equal the sum of the lines',
      });
    }
    if (compareDecimal(sumDecimals(b.lines.map((l) => l.nprEquivalent)), b.totalNpr) !== 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['totalNpr'],
        message: 'The NPR total must equal the sum of the NPR equivalents',
      });
    }
    if (b.currency === 'NPR') {
      b.lines.forEach((l, i) => {
        if (compareDecimal(l.amount, l.nprEquivalent) !== 0) {
          ctx.addIssue({
            code: 'custom',
            path: ['lines', i, 'nprEquivalent'],
            message: 'An NPR line is its own NPR equivalent',
          });
        }
      });
    }
  });
export type ProjectBudgetDraft = z.infer<typeof ProjectBudgetDraftSchema>;

export const CreateProjectBudgetBodySchema = z.strictObject({
  kind: BudgetKindSchema,
  budget: ProjectBudgetDraftSchema,
  /** Required for a revision: why the approved baseline changes. */
  reason: P5ReasonSchema.optional(),
});
export type CreateProjectBudgetBody = z.infer<typeof CreateProjectBudgetBodySchema>;

export const UpdateProjectBudgetBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
  budget: ProjectBudgetDraftSchema,
});

export const SubmitProjectBudgetBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
});

export const ProjectBudgetDtoSchema = z
  .strictObject({
    id: p5Id,
    projectId: p5Id,
    kind: BudgetKindSchema,
    /** 0 for the baseline, 1.. for revisions. */
    revisionNo: z.number().int().min(0),
    status: BudgetStatusSchema,
    currency: CurrencySchema,
    lines: z.array(ProjectBudgetLineSchema),
    total: DecimalString,
    totalNpr: DecimalString,
    /** Variance against the approved baseline, in NPR (US-208). Null for the baseline itself. */
    varianceNpr: DecimalString.nullable(),
    approvalRequestId: p5Id.nullable(),
    approvedAt: p5DateTime.nullable(),
    reason: z.string().nullable(),
    version: z.number().int().min(1),
  })
  .refine(
    (b) =>
      (b.status !== 'approved' && b.status !== 'superseded') ||
      (b.approvalRequestId !== null && b.approvedAt !== null),
    {
      path: ['approvalRequestId'],
      message:
        'An approved or superseded version names its approved project_budget request (D-P5-09, US-208)',
    },
  );
export type ProjectBudgetDto = z.infer<typeof ProjectBudgetDtoSchema>;

/** The `project_budget` workflow's facts (D-P5-09). `amountNpr` is the version's NPR total. */
export const ProjectBudgetApprovalFactsSchema = z.strictObject({
  amountNpr: DecimalString,
  budgetKind: BudgetKindSchema,
  requesterIsFounder: z.boolean(),
  projectId: p5Id,
});
export type ProjectBudgetApprovalFacts = z.infer<typeof ProjectBudgetApprovalFactsSchema>;

/**
 * Who approves a budget of this NPR total (D-P5-09): Management always, and the Founder above NPR 1,000,000. When the
 * Founder raised it, a second Management approver replaces the Founder (AD8).
 */
export function budgetApprovalBand(totalNpr: string): Exclude<P5ApprovalBand, 'base'> {
  return approvalBandOf(totalNpr) === 'founder' ? 'founder' : 'management';
}
