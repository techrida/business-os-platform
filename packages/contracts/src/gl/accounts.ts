// Chart of accounts, account roles and links (P7 unit F04). Routes: names/finance/api.md section 4.1.
import { z } from 'zod';

import { GlAccountRefDtoSchema } from '../finance/common.js';
import { limitOffset, searchParam } from '../list-query.js';
import { CurrencySchema, DecimalString } from '../money.js';
import { GlAccountRoleKeySchema } from '../posting/account-roles.js';
import { GlAccountTypeSchema, GlSideSchema } from '../posting/books.js';
import { CashFlowTagSchema, GlAccountStatusSchema } from './ledger.js';

export const GL_CONFIG_CHANGE_KINDS = [
  'account_create',
  'account_update',
  'account_retire',
  'template_load',
  'roles_set',
  'links_set',
] as const;
export const GlConfigChangeKindSchema = z.enum(GL_CONFIG_CHANGE_KINDS);
export type GlConfigChangeKind = z.infer<typeof GlConfigChangeKindSchema>;

export const GL_CONFIG_CHANGE_STATUSES = [
  'pending_approval',
  'applied',
  'rejected',
  'withdrawn',
] as const;
export const GlConfigChangeStatusSchema = z.enum(GL_CONFIG_CHANGE_STATUSES);
export type GlConfigChangeStatus = z.infer<typeof GlConfigChangeStatusSchema>;

const text = (max: number) => z.string().trim().min(1).max(max);
const ver = z.number().int().min(1);

export const GlAccountDtoSchema = z.strictObject({
  id: z.guid(),
  code: z.string(),
  name: z.string(),
  type: GlAccountTypeSchema,
  parentId: z.guid().nullable(),
  isPostable: z.boolean(),
  isControl: z.boolean(),
  normalSide: GlSideSchema,
  currency: CurrencySchema.nullable(),
  cashFlowTag: CashFlowTagSchema.nullable(),
  effectiveFrom: z.iso.date(),
  effectiveTo: z.iso.date().nullable(),
  status: GlAccountStatusSchema,
  retiredAt: z.iso.datetime({ offset: true }).nullable(),
  isExample: z.boolean(),
  signoffId: z.guid().nullable(),
  version: z.number().int(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  depth: z.number().int(),
  hasLines: z.boolean(),
  roles: z.array(GlAccountRoleKeySchema),
  /** Balance in the current generation, signed so that a normal balance is positive. "0.00" with no lines. */
  balanceNpr: DecimalString,
});
export type GlAccountDto = z.infer<typeof GlAccountDtoSchema>;

export const GlAccountListQuerySchema = z.strictObject({
  type: GlAccountTypeSchema.optional(),
  status: GlAccountStatusSchema.optional(),
  q: searchParam.optional(),
  postable: z.enum(['true', 'false']).optional(),
  export: z.literal('1').optional(),
});
export type GlAccountListQuery = z.infer<typeof GlAccountListQuerySchema>;

export const CreateGlAccountBodySchema = z
  .strictObject({
    code: text(20),
    name: text(160),
    type: GlAccountTypeSchema,
    parentId: z.guid().nullable(),
    isPostable: z.boolean(),
    isControl: z.boolean(),
    currency: CurrencySchema.nullable(),
    cashFlowTag: CashFlowTagSchema.nullable(),
    effectiveFrom: z.iso.date(),
  })
  .refine((b) => !b.isControl || b.isPostable, {
    message: 'A control account must be postable',
    path: ['isControl'],
  });
export type CreateGlAccountBody = z.infer<typeof CreateGlAccountBodySchema>;

export const UpdateGlAccountBodySchema = z.strictObject({
  expectedVersion: ver,
  account: z.strictObject({
    name: text(160).optional(),
    parentId: z.guid().nullable().optional(),
    isPostable: z.boolean().optional(),
    isControl: z.boolean().optional(),
    cashFlowTag: CashFlowTagSchema.nullable().optional(),
  }),
});
export type UpdateGlAccountBody = z.infer<typeof UpdateGlAccountBodySchema>;

export const RetireGlAccountBodySchema = z.strictObject({
  expectedVersion: ver,
  effectiveTo: z.iso.date(),
});
export type RetireGlAccountBody = z.infer<typeof RetireGlAccountBodySchema>;

export const LoadChartTemplateBodySchema = z.strictObject({ template: z.literal('default') });
export type LoadChartTemplateBody = z.infer<typeof LoadChartTemplateBodySchema>;

export const GlAccountRoleDtoSchema = z.strictObject({
  roleKey: GlAccountRoleKeySchema,
  label: z.string(),
  accountType: GlAccountTypeSchema,
  required: z.boolean(),
  account: GlAccountRefDtoSchema.nullable(),
  effectiveFrom: z.iso.date().nullable(),
});
export type GlAccountRoleDto = z.infer<typeof GlAccountRoleDtoSchema>;

export const SetGlAccountRolesBodySchema = z.strictObject({
  roles: z
    .array(
      z.strictObject({
        roleKey: GlAccountRoleKeySchema,
        glAccountId: z.guid(),
        effectiveFrom: z.iso.date(),
      }),
    )
    .min(1),
});
export type SetGlAccountRolesBody = z.infer<typeof SetGlAccountRolesBodySchema>;

export const GlLinkOwnerDtoSchema = z.strictObject({
  ownerType: z.string(),
  label: z.string(),
  purposes: z.array(z.string()),
  rows: z.array(z.strictObject({ ownerId: z.guid(), label: z.string(), active: z.boolean() })),
});
export type GlLinkOwnerDto = z.infer<typeof GlLinkOwnerDtoSchema>;

export const GlAccountLinkListQuerySchema = z.strictObject({
  ownerType: z.string().optional(),
  ownerId: z.guid().optional(),
});
export type GlAccountLinkListQuery = z.infer<typeof GlAccountLinkListQuerySchema>;

export const GlAccountLinkDtoSchema = z.strictObject({
  ownerType: z.string(),
  ownerId: z.guid(),
  ownerLabel: z.string(),
  purpose: z.string(),
  account: GlAccountRefDtoSchema,
});
export type GlAccountLinkDto = z.infer<typeof GlAccountLinkDtoSchema>;

export const SetGlAccountLinksBodySchema = z.strictObject({
  links: z
    .array(
      z.strictObject({
        ownerType: z.string(),
        ownerId: z.guid(),
        purpose: z.string(),
        glAccountId: z.guid().nullable(),
      }),
    )
    .min(1),
});
export type SetGlAccountLinksBody = z.infer<typeof SetGlAccountLinksBodySchema>;

export const GlConfigChangePayloadSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('account_create'), body: CreateGlAccountBodySchema }),
  z.strictObject({
    kind: z.literal('account_update'),
    accountId: z.guid(),
    body: UpdateGlAccountBodySchema,
  }),
  z.strictObject({
    kind: z.literal('account_retire'),
    accountId: z.guid(),
    body: RetireGlAccountBodySchema,
  }),
  z.strictObject({ kind: z.literal('template_load'), body: LoadChartTemplateBodySchema }),
  z.strictObject({ kind: z.literal('roles_set'), body: SetGlAccountRolesBodySchema }),
  z.strictObject({ kind: z.literal('links_set'), body: SetGlAccountLinksBodySchema }),
]);
export type GlConfigChangePayload = z.infer<typeof GlConfigChangePayloadSchema>;

export const GlConfigChangeListQuerySchema = z.strictObject({
  status: GlConfigChangeStatusSchema.optional(),
  ...limitOffset(),
});
export type GlConfigChangeListQuery = z.infer<typeof GlConfigChangeListQuerySchema>;

export const GlConfigChangeDtoSchema = z.strictObject({
  id: z.guid(),
  kind: GlConfigChangeKindSchema,
  payload: GlConfigChangePayloadSchema,
  summary: z.string(),
  status: GlConfigChangeStatusSchema,
  approvalRequestId: z.guid().nullable(),
  requestedBy: z.guid(),
  appliedAt: z.iso.datetime({ offset: true }).nullable(),
  version: z.number().int(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  requestedByName: z.string(),
});
export type GlConfigChangeDto = z.infer<typeof GlConfigChangeDtoSchema>;
