// Pure helpers of the chart of accounts (P7 unit F04): normal side, depth, balance, change summaries and the DTO
// mappers. No Nest, no database.
import {
  CurrencySchema,
  GlConfigChangePayloadSchema,
  type GlAccountDto,
  type GlAccountRoleKey,
  type GlAccountType,
  type GlConfigChangeDto,
  type GlConfigChangePayload,
} from '@bos/contracts';
import type { glAccounts, glConfigChanges } from '@bos/db';
import Decimal from 'decimal.js';

export type GlAccountRow = typeof glAccounts.$inferSelect;
export type GlConfigChangeRow = typeof glConfigChanges.$inferSelect;

export const DEFAULT_CHART_EFFECTIVE_FROM = '2000-01-01';

/** Copy of GL_CONFIG_CHANGE_WORKFLOW_SPEC in tools/seed-zitadel/src/workflow-specs.ts; workflow-seed-parity.test.ts pins it. */
export const GL_CONFIG_CHANGE_WORKFLOW_SPEC: unknown = {
  documentType: 'gl_config_change',
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Finance approves every change to the chart of accounts, its account roles and links',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

export function normalSideOf(type: GlAccountType): 'debit' | 'credit' {
  return type === 'asset' || type === 'expense' ? 'debit' : 'credit';
}

/** Every ancestor, nearest first. A corrupt cycle is an error, not a silently truncated balance. */
export function ancestorIds(id: string, parentOf: ReadonlyMap<string, string | null>): string[] {
  const visited = new Set([id]);
  const ancestors: string[] = [];
  let parent = parentOf.get(id) ?? null;
  while (parent !== null) {
    if (visited.has(parent)) throw new Error('Account hierarchy contains a cycle');
    visited.add(parent);
    ancestors.push(parent);
    parent = parentOf.get(parent) ?? null;
  }
  return ancestors;
}

export function depthOf(id: string, parentOf: ReadonlyMap<string, string | null>): number {
  return ancestorIds(id, parentOf).length;
}

/** The balance signed so that a normal balance is positive, to two decimals. */
export function balanceOf(type: GlAccountType, debitNpr: string, creditNpr: string): string {
  const debit = new Decimal(debitNpr);
  const credit = new Decimal(creditNpr);
  const balance = normalSideOf(type) === 'debit' ? debit.minus(credit) : credit.minus(debit);
  return balance.toFixed(2);
}

const SUMMARY_MAX = 160;

const UPDATE_FIELDS = [
  ['name', 'name'],
  ['parentId', 'parent'],
  ['isPostable', 'postable'],
  ['isControl', 'control'],
  ['cashFlowTag', 'cash flow'],
] as const;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function summaryText(payload: GlConfigChangePayload, names: ReadonlyMap<string, string>): string {
  const accountName = (id: string) => names.get(id) ?? id.slice(0, 8);
  switch (payload.kind) {
    case 'account_create':
      return `Add account ${payload.body.code} ${payload.body.name}`;
    case 'account_update': {
      const account = payload.body.account;
      const fields = UPDATE_FIELDS.filter(([key]) => account[key] !== undefined).map(
        ([, label]) => label,
      );
      const list = fields.length > 0 ? ` (${fields.join(', ')})` : '';
      return `Change account ${accountName(payload.accountId)}${list}`;
    }
    case 'account_retire':
      return `Retire account ${accountName(payload.accountId)} from ${payload.body.effectiveTo}`;
    case 'template_load':
      return 'Load the default chart of accounts';
    case 'roles_set':
      return `Set ${plural(payload.body.roles.length, 'account role')}`;
    case 'links_set':
      return `Set ${plural(payload.body.links.length, 'account link')}`;
  }
}

/** One line for the change list and the approval title, at most 160 characters. */
export function configChangeSummary(
  payload: GlConfigChangePayload,
  names: ReadonlyMap<string, string> = new Map(),
): string {
  const text = summaryText(payload, names);
  return text.length > SUMMARY_MAX ? `${text.slice(0, SUMMARY_MAX - 1)}…` : text;
}

export function glAccountDto(
  row: GlAccountRow,
  extras: { depth: number; hasLines: boolean; roles: GlAccountRoleKey[]; balanceNpr: string },
): GlAccountDto {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    type: row.type,
    parentId: row.parentId,
    isPostable: row.isPostable,
    isControl: row.isControl,
    normalSide: row.normalSide,
    currency: CurrencySchema.nullable().parse(row.currency),
    cashFlowTag: row.cashFlowTag,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    status: row.status,
    retiredAt: row.retiredAt?.toISOString() ?? null,
    isExample: row.isExample,
    signoffId: row.signoffId,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    ...extras,
  };
}

export function configChangeDto(
  row: GlConfigChangeRow,
  requestedByName: string,
): GlConfigChangeDto {
  return {
    id: row.id,
    kind: row.kind,
    payload: GlConfigChangePayloadSchema.parse(row.payload),
    summary: row.summary,
    status: row.status,
    approvalRequestId: row.approvalRequestId,
    requestedBy: row.requestedBy,
    appliedAt: row.appliedAt?.toISOString() ?? null,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    requestedByName,
  };
}
