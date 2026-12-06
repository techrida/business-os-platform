// Posting rules, rule sets and the posting preview (P7 unit F06). Routes: names/finance/api.md section 4.3.
import { z } from 'zod';

import { ConditionSchema } from '../approvals.js';
import { DecimalString } from '../money.js';
import { GlAccountRoleKeySchema } from '../posting/account-roles.js';
import { GlSideSchema } from '../posting/books.js';
import { PostingEventV2Schema } from '../posting/event.js';

const id = z.guid();
const ver = z.number().int().min(1);
const instant = z.iso.datetime({ offset: true });

export const POSTING_RULE_SET_STATUSES = [
  'draft',
  'pending_approval',
  'active',
  'retired',
] as const;
export const PostingRuleSetStatusSchema = z.enum(POSTING_RULE_SET_STATUSES);
export type PostingRuleSetStatus = z.infer<typeof PostingRuleSetStatusSchema>;

export const POSTING_ACCOUNT_SOURCES = ['role', 'link', 'fixed'] as const;
export const PostingAccountSourceSchema = z.enum(POSTING_ACCOUNT_SOURCES);
export type PostingAccountSource = z.infer<typeof PostingAccountSourceSchema>;

export const POSTING_EXCEPTION_CODES = [
  'NO_RULE',
  'NO_ACCOUNT',
  'UNBALANCED',
  'PERIOD_CLOSED',
  'PERIOD_NOT_SET_UP',
  'SOURCE_MISSING',
  'EXAMPLE_CONFIG',
  /** A database rule refused the journal (a foreign key, a numeric size, a check): lead ruling on F06 Q2. */
  'POSTING_REFUSED_BY_DATABASE',
] as const;
export const PostingExceptionCodeSchema = z.enum(POSTING_EXCEPTION_CODES);
export type PostingExceptionCode = z.infer<typeof PostingExceptionCodeSchema>;

export const POSTING_EXCEPTION_STATUSES = ['open', 'resolved', 'ignored_with_reason'] as const;
export const PostingExceptionStatusSchema = z.enum(POSTING_EXCEPTION_STATUSES);
export type PostingExceptionStatus = z.infer<typeof PostingExceptionStatusSchema>;

export const POSTING_DIMENSION_KEYS = [
  'party',
  'projectId',
  'costCenterId',
  'departmentId',
  'employeeId',
  'taxCodeId',
  'withholdingCodeId',
  'openItemId',
  'assetId',
  'bankAccountId',
  'cashAccountId',
] as const;
export const PostingDimensionKeySchema = z.enum(POSTING_DIMENSION_KEYS);
export type PostingDimensionKey = z.infer<typeof PostingDimensionKeySchema>;

/** The facts a rule's condition may test; the engine sets all five for every component. */
export const POSTING_RULE_FACTS = [
  'linkOwnerType',
  'hasLink',
  'currency',
  'partyKind',
  'sourceType',
] as const;
export type PostingRuleFact = (typeof POSTING_RULE_FACTS)[number];

export const PostingRuleDtoSchema = z.strictObject({
  id,
  ruleSetId: id,
  eventType: z.string(),
  componentKey: z.string(),
  lineNo: z.number().int(),
  side: GlSideSchema,
  accountSource: PostingAccountSourceSchema,
  roleKey: z.string().nullable(),
  linkPurpose: z.string().nullable(),
  glAccountId: id.nullable(),
  condition: ConditionSchema.nullable(),
  carryDimensions: z.array(PostingDimensionKeySchema),
  memoTemplate: z.string().nullable(),
  createdAt: instant,
  updatedAt: instant,
});
export type PostingRuleDto = z.infer<typeof PostingRuleDtoSchema>;

export const PostingRuleSetDtoSchema = z.strictObject({
  id,
  version: z.number().int(),
  status: PostingRuleSetStatusSchema,
  effectiveFrom: z.iso.date().nullable(),
  isExample: z.boolean(),
  signoffId: id.nullable(),
  approvalRequestId: id.nullable(),
  createdBy: id,
  submittedAt: instant.nullable(),
  activatedAt: instant.nullable(),
  retiredAt: instant.nullable(),
  /** row_version (api.md rule A8). */
  rowVersion: z.number().int(),
  createdAt: instant,
  updatedAt: instant,
  ruleCount: z.number().int(),
});
export type PostingRuleSetDto = z.infer<typeof PostingRuleSetDtoSchema>;

export const PostingRuleSetDetailDtoSchema = PostingRuleSetDtoSchema.extend({
  rules: z.array(PostingRuleDtoSchema),
});
export type PostingRuleSetDetailDto = z.infer<typeof PostingRuleSetDetailDtoSchema>;

export const CreateRuleSetBodySchema = z.strictObject({ from: z.enum(['active', 'template']) });
export type CreateRuleSetBody = z.infer<typeof CreateRuleSetBodySchema>;

export const PostingRuleInputSchema = z.strictObject({
  eventType: z.string(),
  componentKey: z.string(),
  lineNo: z.number().int().min(1),
  side: GlSideSchema,
  accountSource: PostingAccountSourceSchema,
  roleKey: GlAccountRoleKeySchema.optional(),
  linkPurpose: z.string().optional(),
  glAccountId: id.optional(),
  condition: ConditionSchema.optional(),
  carryDimensions: z.array(PostingDimensionKeySchema),
  memoTemplate: z.string().max(200).optional(),
});
export type PostingRuleInput = z.infer<typeof PostingRuleInputSchema>;

export const SaveRulesBodySchema = z.strictObject({
  expectedVersion: ver,
  rules: z.array(PostingRuleInputSchema),
});
export type SaveRulesBody = z.infer<typeof SaveRulesBodySchema>;

export const SubmitRuleSetBodySchema = z.strictObject({
  expectedVersion: ver,
  effectiveFrom: z.iso.date(),
});
export type SubmitRuleSetBody = z.infer<typeof SubmitRuleSetBodySchema>;

export const PostingPreviewBodySchema = z
  .strictObject({
    event: PostingEventV2Schema.optional(),
    postingEventId: id.optional(),
    ruleSetId: id.optional(),
  })
  .refine((b) => (b.event === undefined) !== (b.postingEventId === undefined), {
    message: 'Send exactly one of event and postingEventId',
  });
export type PostingPreviewBody = z.infer<typeof PostingPreviewBodySchema>;

export const PreviewLineDtoSchema = z.strictObject({
  lineNo: z.number().int(),
  accountId: id,
  accountCode: z.string(),
  accountName: z.string(),
  side: GlSideSchema,
  amountNpr: DecimalString,
  componentKey: z.string().nullable(),
});
export type PreviewLineDto = z.infer<typeof PreviewLineDtoSchema>;

export const PostingPreviewDtoSchema = z.discriminatedUnion('ok', [
  z.strictObject({
    ok: z.literal(true),
    lines: z.array(PreviewLineDtoSchema),
    totalNpr: DecimalString,
  }),
  z.strictObject({
    ok: z.literal(false),
    code: PostingExceptionCodeSchema,
    detail: z.record(z.string(), z.unknown()),
    reason: z.string(),
  }),
]);
export type PostingPreviewDto = z.infer<typeof PostingPreviewDtoSchema>;
