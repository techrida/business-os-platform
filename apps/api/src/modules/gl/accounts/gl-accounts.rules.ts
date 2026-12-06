// Pure helpers of the chart of accounts (P7 unit F04): normal side, depth, balance, change summaries and the DTO
// mappers. No Nest, no database.
import type {
  GlAccountDto,
  GlAccountRoleKey,
  GlAccountType,
  GlConfigChangeDto,
  GlConfigChangePayload,
} from '@bos/contracts';
import type { glAccounts, glConfigChanges } from '@bos/db';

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

export function normalSideOf(_type: GlAccountType): 'debit' | 'credit' {
  throw new Error('not implemented');
}

export function depthOf(_id: string, _parentOf: ReadonlyMap<string, string | null>): number {
  throw new Error('not implemented');
}

export function balanceOf(_type: GlAccountType, _debitNpr: string, _creditNpr: string): string {
  throw new Error('not implemented');
}

export function configChangeSummary(_payload: GlConfigChangePayload): string {
  throw new Error('not implemented');
}

export function glAccountDto(
  _row: GlAccountRow,
  _extras: { depth: number; hasLines: boolean; roles: GlAccountRoleKey[]; balanceNpr: string },
): GlAccountDto {
  throw new Error('not implemented');
}

export function configChangeDto(
  _row: GlConfigChangeRow,
  _requestedByName: string,
): GlConfigChangeDto {
  throw new Error('not implemented');
}
