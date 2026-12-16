// Change requests (US-212 to US-214, D-P5-08). A request is priced (it changes what the customer pays) or not. A
// priced one is an addition (a positive amount: a new sales-order line and a higher total) or a descope (a negative
// amount: planned lines reduced, or a credit note when they were already billed). The sales-order change is a
// controlled amendment that keeps the positive-line and sum constraints of 0020_sales_orders.sql.
//
// Carry-forward 2: the signed addendum and the approval band both look at the MAGNITUDE of the NPR equivalent, so a
// descope of NPR -150,000 needs an addendum and Management just as an addition of NPR 150,000 does.
import { z } from 'zod';

import { CurrencySchema, DecimalString } from '../money.js';
import {
  allDecimals,
  approvalBandOf,
  CR_ADDENDUM_THRESHOLD_NPR,
  compareDecimal,
  decimalMagnitude,
  decimalToHundredths,
  magnitudeAbove,
  P5ExpectedVersionSchema,
  P5ReasonSchema,
  type P5ApprovalBand,
  p5DateTime,
  p5Id,
} from './common.js';

import { CHANGE_REQUEST_STATUSES } from '../constants/projects-change-requests.js';
export { CHANGE_REQUEST_STATUSES } from '../constants/projects-change-requests.js';

export const ChangeRequestStatusSchema = z.enum(CHANGE_REQUEST_STATUSES);
export type ChangeRequestStatus = z.infer<typeof ChangeRequestStatusSchema>;

/** Who raised it: a customer in the portal (US-212) or staff on the customer's behalf. */
export const CHANGE_REQUEST_ORIGINS = ['portal', 'staff'] as const;
export const ChangeRequestOriginSchema = z.enum(CHANGE_REQUEST_ORIGINS);

export const CHANGE_REQUEST_PRICING = ['priced', 'non_priced'] as const;
export const ChangeRequestPricingSchema = z.enum(CHANGE_REQUEST_PRICING);
export type ChangeRequestPricing = z.infer<typeof ChangeRequestPricingSchema>;

/** The direction of a priced change, from the sign of its amount (D-P5-08). */
export type ChangeRequestDirection = 'addition' | 'descope' | 'none';
export function changeDirection(nprEquivalent: string): ChangeRequestDirection {
  const sign = compareDecimal(nprEquivalent, '0');
  return sign > 0 ? 'addition' : sign < 0 ? 'descope' : 'none';
}

/**
 * D-P5-08 and carry-forward 2: a signed addendum is required when the NPR equivalent, added OR removed, is above NPR
 * 100,000. Exact decimal comparison on the magnitude; never on the signed value alone.
 */
export function requiresSignedAddendum(nprEquivalent: string): boolean {
  return magnitudeAbove(nprEquivalent, CR_ADDENDUM_THRESHOLD_NPR);
}

/** The approval band of a change request: by the magnitude of its NPR equivalent, so a descope is not under-routed. */
export function changeRequestApprovalBand(nprEquivalent: string): P5ApprovalBand {
  return approvalBandOf(nprEquivalent);
}

/** A customer or staff member raises a change request with files (US-212). */
export const CreateChangeRequestBodySchema = z.strictObject({
  projectId: p5Id,
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(20000),
  reason: z.string().trim().min(1).max(5000),
  documentIds: z.array(p5Id).max(20).default([]),
});
export type CreateChangeRequestBody = z.infer<typeof CreateChangeRequestBodySchema>;

/**
 * The Project Manager's impact assessment (US-213): omitted cost fields and quotation links keep their stored values. A priced
 * request carries its signed amount and NPR equivalent; a non-priced one carries none.
 */
export const ChangeRequestAssessmentSchema = z
  .strictObject({
    expectedVersion: P5ExpectedVersionSchema,
    scopeImpact: z.string().trim().min(1).max(10000),
    effortHours: z.string().regex(/^\d{1,6}(\.\d{1,2})?$/),
    timelineImpactDays: z.number().int().min(-3650).max(3650),
    budgetImpact: z.string().trim().min(1).max(5000),
    pricing: ChangeRequestPricingSchema,
    currency: CurrencySchema.nullable(),
    /** Signed: positive adds to the order, negative is a descope. */
    amount: DecimalString.nullable(),
    nprEquivalent: DecimalString.nullable(),
    /** Internal: never sent to the portal. */
    internalCostImpactNpr: DecimalString.nullable().optional(),
    /** Ignored since C29: the server works the margin out from nprEquivalent and internalCostImpactNpr. */
    marginImpactPct: z.string().nullable().optional(),
    /** A revised quotation or addendum this request links to, when one is needed (US-213). */
    revisedQuotationId: p5Id.nullable().optional(),
  })
  .superRefine((a, ctx) => {
    const priced = a.pricing === 'priced';
    for (const key of ['currency', 'amount', 'nprEquivalent'] as const) {
      if (priced !== (a[key] !== null)) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: priced
            ? 'A priced change request needs this'
            : 'A non-priced change request has no price',
        });
      }
    }
    // A malformed amount already failed its field; comparing it would throw.
    if (
      priced &&
      a.amount !== null &&
      a.nprEquivalent !== null &&
      allDecimals([a.amount, a.nprEquivalent])
    ) {
      if (compareDecimal(a.nprEquivalent, '0') === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['nprEquivalent'],
          message: 'A priced change cannot be zero',
        });
      }
      const sameSign =
        decimalToHundredths(a.amount) < 0n === decimalToHundredths(a.nprEquivalent) < 0n;
      if (!sameSign) {
        ctx.addIssue({
          code: 'custom',
          path: ['nprEquivalent'],
          message: 'The NPR equivalent must have the same sign as the amount',
        });
      }
      if (a.currency === 'NPR' && compareDecimal(a.amount, a.nprEquivalent) !== 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['nprEquivalent'],
          message: 'An NPR amount is its own NPR equivalent',
        });
      }
    }
  });
export type ChangeRequestAssessment = z.infer<typeof ChangeRequestAssessmentSchema>;

/**
 * Submit for commercial approval. When the request needs a signed addendum, the addendum document is required here
 * (the API checks `requiresSignedAddendum` on the stored NPR equivalent).
 */
export const SubmitChangeRequestBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
  signedAddendumDocumentId: p5Id.nullable().optional(),
});

/** Apply an approved, customer-accepted priced request to the sales order (the controlled amendment, D-P5-08). */
export const ApplyChangeRequestBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
  /** For a descope of lines already billed: issue a credit note instead of reducing the planned lines. */
  descopeMode: z.enum(['reduce_planned_lines', 'credit_note']).optional(),
});

export const WithdrawChangeRequestBodySchema = z.strictObject({
  expectedVersion: P5ExpectedVersionSchema,
  reason: P5ReasonSchema,
});

/**
 * The `change_request` workflow's facts. `amountNpr` is the MAGNITUDE of the NPR equivalent (`decimalMagnitude`),
 * because a workflow threshold is unsigned (WorkflowAmountString); `direction` keeps the sign for the approver.
 */
export const ChangeRequestApprovalFactsSchema = z.strictObject({
  amountNpr: DecimalString.refine(
    (v) => !v.startsWith('-'),
    'Pass the magnitude, never a signed amount',
  ),
  direction: z.enum(['addition', 'descope', 'none']),
  pricing: ChangeRequestPricingSchema,
  requiresSignedAddendum: z.boolean(),
  requesterIsFounder: z.boolean(),
  projectId: p5Id,
});
export type ChangeRequestApprovalFacts = z.infer<typeof ChangeRequestApprovalFactsSchema>;

/** The approval facts of a request with this signed NPR equivalent (null for a non-priced request). */
export function changeRequestApprovalFacts(input: {
  nprEquivalent: string | null;
  requesterIsFounder: boolean;
  projectId: string;
}): ChangeRequestApprovalFacts {
  const signed = input.nprEquivalent ?? '0.00';
  return ChangeRequestApprovalFactsSchema.parse({
    amountNpr: decimalMagnitude(signed),
    direction: changeDirection(signed),
    pricing: input.nprEquivalent === null ? 'non_priced' : 'priced',
    requiresSignedAddendum: requiresSignedAddendum(signed),
    requesterIsFounder: input.requesterIsFounder,
    projectId: input.projectId,
  });
}

/** A change request as staff read it. The internal cost and margin fields need `project.cost.read`. */
export const ChangeRequestDtoSchema = z.strictObject({
  id: p5Id,
  projectId: p5Id,
  number: z.string().min(1),
  origin: ChangeRequestOriginSchema,
  title: z.string().min(1),
  description: z.string(),
  reason: z.string(),
  status: ChangeRequestStatusSchema,
  requestedByUserId: p5Id,
  pricing: ChangeRequestPricingSchema.nullable(),
  currency: CurrencySchema.nullable(),
  amount: DecimalString.nullable(),
  nprEquivalent: DecimalString.nullable(),
  requiresSignedAddendum: z.boolean(),
  signedAddendumDocumentId: p5Id.nullable(),
  revisedQuotationId: p5Id.nullable(),
  scopeImpact: z.string().nullable(),
  effortHours: z.string().nullable(),
  timelineImpactDays: z.number().int().nullable(),
  budgetImpact: z.string().nullable(),
  internalCostImpactNpr: DecimalString.nullable().optional(),
  marginImpactPct: z.string().nullable().optional(),
  approvalRequestId: p5Id.nullable(),
  customerDecision: z.enum(['pending', 'approved', 'rejected']).nullable(),
  customerDecidedAt: p5DateTime.nullable(),
  documentIds: z.array(p5Id),
  version: z.number().int().min(1),
  createdAt: p5DateTime,
});
export type ChangeRequestDto = z.infer<typeof ChangeRequestDtoSchema>;
