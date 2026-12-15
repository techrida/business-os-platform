import { SETTINGS } from '@bos/contracts';
import { documentTemplates } from '@bos/db';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { and, eq, isNotNull } from 'drizzle-orm';

import type { RoleCache } from '../authz/role-cache';
import type { DbTransaction } from '../db/db.module';
import type { TxScope } from '../db/tx';
import { loadAssignmentParties, partyHolds } from '../../modules/leads/lead-assignee';
import { readSetting } from './settings.service';

export async function assertContractSigningReady(tx: DbTransaction, scope: TxScope): Promise<void> {
  const missing: string[] = [];
  const signatories = (await readSetting(tx, scope, 'contracts.signatories')).value;
  if (signatories.length === 0) missing.push('signatories');
  const [template] = await tx
    .select({ id: documentTemplates.id })
    .from(documentTemplates)
    .where(
      and(
        eq(documentTemplates.tenantId, scope.tenantId),
        eq(documentTemplates.organizationId, scope.organizationId),
        eq(documentTemplates.documentType, 'contract'),
        eq(documentTemplates.status, 'published'),
        isNotNull(documentTemplates.wordingConfirmedAt),
      ),
    )
    .limit(1);
  if (template === undefined) missing.push('wording');
  if (missing.length > 0) {
    throw new ConflictException({
      code: 'signing_not_ready',
      message: 'Name the company signatories and confirm a contract template first.',
      details: { missing: missing.join(',') },
    });
  }
}

export async function assertSignatoriesValid(
  tx: DbTransaction,
  scope: TxScope,
  userIds: readonly string[],
  roleCache: RoleCache,
): Promise<void> {
  if (userIds.length === 0) return;
  const candidates = await loadAssignmentParties(tx, scope, userIds);
  for (const userId of userIds) {
    const candidate = candidates.find((item) => item.userId === userId);
    if (
      candidate === undefined ||
      !(await partyHolds(roleCache, scope, candidate, 'contract.sign'))
    ) {
      throw new BadRequestException({
        code: 'invalid_signatory',
        message: 'A chosen signatory cannot sign contracts for the company.',
        details: { userId },
      });
    }
  }
}

export function parseSignatories(value: unknown): string[] | undefined {
  const parsed = SETTINGS['contracts.signatories'].safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
