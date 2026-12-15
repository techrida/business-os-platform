// Fixed asset register contracts (P7 F23; names/finance/api.md 5.14). Depreciation runs and disposals: F24.
import { z } from 'zod';
import { limitOffset, searchParam } from '../list-query.js';
import { DecimalString } from '../money.js';
import { PositiveDecimalString } from '../receivables.js';
export const ASSET_DEPRECIATION_METHODS = ['straight_line', 'diminishing_balance', 'none'] as const;
export const ASSET_CLASS_STATUSES = ['active', 'retired'] as const;
export const FIXED_ASSET_STATUSES = ['draft', 'active', 'disposed'] as const;
export const ASSET_HOLDER_KINDS = ['employee', 'department', 'location'] as const;
export const AssetDepreciationMethodSchema = z.enum(ASSET_DEPRECIATION_METHODS);
export type AssetDepreciationMethod = z.infer<typeof AssetDepreciationMethodSchema>;
export const AssetClassStatusSchema = z.enum(ASSET_CLASS_STATUSES);
export type AssetClassStatus = z.infer<typeof AssetClassStatusSchema>;
export const FixedAssetStatusSchema = z.enum(FIXED_ASSET_STATUSES);
export type FixedAssetStatus = z.infer<typeof FixedAssetStatusSchema>;
export const AssetHolderKindSchema = z.enum(ASSET_HOLDER_KINDS);
export type AssetHolderKind = z.infer<typeof AssetHolderKindSchema>;
export const AssetClassDtoSchema = z.object({
  id: z.guid(),
  name: z.string(),
  method: AssetDepreciationMethodSchema,
  rateBp: z.number().int().nullable(),
  usefulLifeMonths: z.number().int().nullable(),
  residualPct: z.string(),
  isExample: z.boolean(),
  signoffId: z.guid().nullable(),
  status: AssetClassStatusSchema,
  retiredAt: z.iso.datetime().nullable(),
  version: z.number().int().min(1),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  linked: z.boolean(),
  assetCount: z.number().int(),
});
export type AssetClassDto = z.infer<typeof AssetClassDtoSchema>;
const assetClassFields = {
  name: z.string().trim().min(1).max(120),
  method: AssetDepreciationMethodSchema,
  rateBp: z.number().int().min(0).max(10000).optional(),
  usefulLifeMonths: z.number().int().min(1).max(1200).optional(),
  residualPct: z.string().regex(/^\d{1,3}(\.\d{1,2})?$/),
};
export function assetClassMethodIssue(v: {
  method?: AssetDepreciationMethod | undefined;
  rateBp?: number | null | undefined;
  usefulLifeMonths?: number | null | undefined;
}): string | null {
  if (v.method === 'straight_line' && v.usefulLifeMonths == null)
    return 'A straight-line class needs a useful life in months';
  if (v.method === 'diminishing_balance' && (v.rateBp == null || v.rateBp < 1))
    return 'A diminishing-balance class needs a yearly rate above zero';
  return null;
}
export const CreateAssetClassBodySchema = z.strictObject(assetClassFields).superRefine((v, ctx) => {
  const issue = assetClassMethodIssue(v);
  if (issue !== null) ctx.addIssue({ code: 'custom', message: issue, path: ['method'] });
});
export type CreateAssetClassBody = z.infer<typeof CreateAssetClassBodySchema>;
export const UpdateAssetClassBodySchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
  assetClass: z.strictObject(assetClassFields).partial(),
});
export type UpdateAssetClassBody = z.infer<typeof UpdateAssetClassBodySchema>;
export const AssetListQuerySchema = z.strictObject({
  status: FixedAssetStatusSchema.optional(),
  assetClassId: z.guid().optional(),
  holderKind: AssetHolderKindSchema.optional(),
  holderId: z.guid().optional(),
  q: searchParam,
  ...limitOffset(),
});
export type AssetListQuery = z.infer<typeof AssetListQuerySchema>;
export const CreateAssetBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  assetClassId: z.guid(),
  acquiredOn: z.iso.date(),
  cost: PositiveDecimalString,
  serialNo: z.string().trim().min(1).max(120).optional(),
  location: z.string().trim().min(1).max(200).optional(),
  costCenterId: z.guid().optional(),
  projectId: z.guid().optional(),
  purchaseOrderLineId: z.guid().optional(),
  receiptLineId: z.guid().optional(),
  receiptSerialId: z.guid().optional(),
  vendorBillLineId: z.guid().optional(),
  openingAccumulated: DecimalString.optional(),
});
export type CreateAssetBody = z.infer<typeof CreateAssetBodySchema>;
export const UpdateAssetBodySchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
  asset: CreateAssetBodySchema.partial(),
});
export type UpdateAssetBody = z.infer<typeof UpdateAssetBodySchema>;
export const ActivateAssetBodySchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
  inServiceOn: z.iso.date(),
});
export type ActivateAssetBody = z.infer<typeof ActivateAssetBodySchema>;
export const AssignAssetBodySchema = z
  .strictObject({
    expectedVersion: z.number().int().min(1),
    holderKind: AssetHolderKindSchema,
    holderId: z.guid().optional(),
    holderLabel: z.string().trim().min(1).max(200).optional(),
    fromDate: z.iso.date(),
    note: z.string().trim().min(1).max(300).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.holderKind === 'location') {
      if (v.holderLabel === undefined)
        ctx.addIssue({ code: 'custom', message: 'Name the place', path: ['holderLabel'] });
      if (v.holderId !== undefined)
        ctx.addIssue({ code: 'custom', message: 'A place has no id', path: ['holderId'] });
    } else {
      if (v.holderId === undefined)
        ctx.addIssue({ code: 'custom', message: 'Choose the holder', path: ['holderId'] });
      if (v.holderLabel !== undefined)
        ctx.addIssue({
          code: 'custom',
          message: 'Only a place has a label',
          path: ['holderLabel'],
        });
    }
  });
export type AssignAssetBody = z.infer<typeof AssignAssetBodySchema>;
export const FixedAssetDtoSchema = z.object({
  id: z.guid(),
  number: z.string(),
  seq: z.number().int(),
  fiscalYear: z.string(),
  name: z.string(),
  assetClassId: z.guid(),
  acquiredOn: z.iso.date(),
  inServiceOn: z.iso.date().nullable(),
  cost: DecimalString,
  status: FixedAssetStatusSchema,
  purchaseOrderLineId: z.guid().nullable(),
  receiptLineId: z.guid().nullable(),
  receiptSerialId: z.guid().nullable(),
  vendorBillLineId: z.guid().nullable(),
  serialNo: z.string().nullable(),
  location: z.string().nullable(),
  costCenterId: z.guid().nullable(),
  projectId: z.guid().nullable(),
  openingAccumulated: DecimalString,
  disposedOn: z.iso.date().nullable(),
  version: z.number().int().min(1),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  assetClassName: z.string(),
  assetClassIsExample: z.boolean(),
  accumulatedNpr: DecimalString,
  netBookValueNpr: DecimalString,
  holderLabel: z.string().nullable(),
});
export type FixedAssetDto = z.infer<typeof FixedAssetDtoSchema>;
export const AssetAssignmentDtoSchema = z.object({
  id: z.guid(),
  assetId: z.guid(),
  holderKind: AssetHolderKindSchema,
  holderId: z.guid().nullable(),
  holderLabel: z.string().nullable(),
  fromDate: z.iso.date(),
  toDate: z.iso.date().nullable(),
  note: z.string().nullable(),
  createdBy: z.guid(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  holderName: z.string(),
  createdByName: z.string(),
});
export type AssetAssignmentDto = z.infer<typeof AssetAssignmentDtoSchema>;
export const AssetSourceDtoSchema = z.object({
  purchaseOrderId: z.guid().nullable(),
  purchaseOrderNumber: z.string().nullable(),
  receiptId: z.guid().nullable(),
  receiptNumber: z.string().nullable(),
  vendorBillId: z.guid().nullable(),
  vendorBillNumber: z.string().nullable(),
});
export type AssetSourceDto = z.infer<typeof AssetSourceDtoSchema>;
export const ASSET_SOURCE_KINDS = ['receipt_serial', 'bill_line'] as const;
export const AssetSourceKindSchema = z.enum(ASSET_SOURCE_KINDS);
export type AssetSourceKind = z.infer<typeof AssetSourceKindSchema>;
export const AssetSourceSearchQuerySchema = z.strictObject({
  q: z.string().trim().min(2).max(100),
});
export type AssetSourceSearchQuery = z.infer<typeof AssetSourceSearchQuerySchema>;
export const AssetSourceCandidateDtoSchema = z.object({
  kind: AssetSourceKindSchema,
  receiptSerialId: z.guid().nullable(),
  receiptLineId: z.guid().nullable(),
  vendorBillLineId: z.guid().nullable(),
  purchaseOrderLineId: z.guid().nullable(),
  serialNo: z.string().nullable(),
  description: z.string(),
  documentNumber: z.string(),
  amount: DecimalString.nullable(),
  available: z.boolean(),
});
export type AssetSourceCandidateDto = z.infer<typeof AssetSourceCandidateDtoSchema>;
export const FixedAssetDetailDtoSchema = FixedAssetDtoSchema.extend({
  assignments: z.array(AssetAssignmentDtoSchema),
  documentIds: z.array(z.guid()),
  source: AssetSourceDtoSchema,
});
export type FixedAssetDetailDto = z.infer<typeof FixedAssetDetailDtoSchema>;

// Depreciation runs and disposals (P7 unit F24). Routes: names/finance/api.md section 4.21.
export const ASSET_DEPRECIATION_RUN_STATUSES = [
  'draft',
  'pending_approval',
  'posted',
  'reversed',
] as const;
export const AssetDepreciationRunStatusSchema = z.enum(ASSET_DEPRECIATION_RUN_STATUSES);
export type AssetDepreciationRunStatus = z.infer<typeof AssetDepreciationRunStatusSchema>;

export const ASSET_DISPOSAL_KINDS = ['sale', 'scrap', 'loss'] as const;
export const AssetDisposalKindSchema = z.enum(ASSET_DISPOSAL_KINDS);
export type AssetDisposalKind = z.infer<typeof AssetDisposalKindSchema>;

export const ASSET_DISPOSAL_STATUSES = ['draft', 'pending_approval', 'posted', 'rejected'] as const;
export const AssetDisposalStatusSchema = z.enum(ASSET_DISPOSAL_STATUSES);
export type AssetDisposalStatus = z.infer<typeof AssetDisposalStatusSchema>;

export const CreateDepreciationRunBodySchema = z.strictObject({
  fiscalPeriodId: z.guid(),
  isTrial: z.boolean(),
});
export type CreateDepreciationRunBody = z.infer<typeof CreateDepreciationRunBodySchema>;

export const AssetDepreciationRunDtoSchema = z.object({
  id: z.guid(),
  fiscalPeriodId: z.guid(),
  status: AssetDepreciationRunStatusSchema,
  isTrial: z.boolean(),
  approvalRequestId: z.guid().nullable(),
  preparedBy: z.guid(),
  postedAt: z.iso.datetime().nullable(),
  totalNpr: DecimalString,
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  periodName: z.string(),
  lineCount: z.number().int(),
});
export type AssetDepreciationRunDto = z.infer<typeof AssetDepreciationRunDtoSchema>;

export const AssetDepreciationLineDtoSchema = z.object({
  id: z.guid(),
  runId: z.guid(),
  assetId: z.guid(),
  assetClassId: z.guid(),
  costCenterId: z.guid().nullable(),
  openingNbv: DecimalString,
  amount: DecimalString,
  closingNbv: DecimalString,
  createdAt: z.iso.datetime(),
  assetNumber: z.string(),
  assetName: z.string(),
});
export type AssetDepreciationLineDto = z.infer<typeof AssetDepreciationLineDtoSchema>;

export const AssetDepreciationRunDetailDtoSchema = AssetDepreciationRunDtoSchema.extend({
  lines: z.array(AssetDepreciationLineDtoSchema),
});
export type AssetDepreciationRunDetailDto = z.infer<typeof AssetDepreciationRunDetailDtoSchema>;

export const DisposeAssetBodySchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
  disposedOn: z.iso.date(),
  kind: AssetDisposalKindSchema,
  proceeds: DecimalString,
  proceedsBankAccountId: z.guid().optional(),
});
export type DisposeAssetBody = z.infer<typeof DisposeAssetBodySchema>;

export const AssetDisposalDtoSchema = z.object({
  id: z.guid(),
  assetId: z.guid(),
  disposedOn: z.iso.date(),
  kind: AssetDisposalKindSchema,
  proceeds: DecimalString,
  proceedsBankAccountId: z.guid().nullable(),
  approvalRequestId: z.guid().nullable(),
  status: AssetDisposalStatusSchema,
  requestedBy: z.guid(),
  nbvNpr: DecimalString.nullable(),
  gainLossNpr: DecimalString.nullable(),
  postedAt: z.iso.datetime().nullable(),
  version: z.number().int(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type AssetDisposalDto = z.infer<typeof AssetDisposalDtoSchema>;

/** The asset page's schedule: posted months, then up to 12 projected months (new name, F24). */
export const AssetDepreciationScheduleDtoSchema = z.object({
  assetId: z.guid(),
  residualNpr: DecimalString,
  posted: z.array(
    z.object({
      runId: z.guid(),
      periodName: z.string(),
      endDate: z.iso.date(),
      status: AssetDepreciationRunStatusSchema,
      amountNpr: DecimalString,
      closingNbvNpr: DecimalString,
    }),
  ),
  projected: z.array(
    z.object({
      monthNo: z.number().int().min(1),
      amountNpr: DecimalString,
      closingNbvNpr: DecimalString,
    }),
  ),
});
export type AssetDepreciationScheduleDto = z.infer<typeof AssetDepreciationScheduleDtoSchema>;
