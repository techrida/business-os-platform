// Test-only shim for VerificationService.create while verification/** still selects its party owner by
// parties.kind (the Wave 3 party-owners unit adapts it to party_roles). It creates the vendor KYB case the way
// the unified adapter will, so the vendor tests exercise the rest of the real verification flow.
import { type CreateVerificationCaseBody } from '../verification/verification.types';
import { verificationCases } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import type { Principal } from '../../platform/authz/principal';
import type { Db, DbTransaction } from '../../platform/db/db.module';
import type { Actor, TxScope } from '../../platform/db/tx';
import { NotFoundException } from '@nestjs/common';
import { defaultChecklistFor } from '../verification/verification.rules';
import { toVerificationCaseDto } from '../verification/verification.service';
import { withTx } from '../../platform/db/tx';
import { VendorPartyOwner } from './vendor-party-owner';

interface CallerLike {
  current(): { scope: TxScope; actor: Actor; principal: Principal };
}

interface AuthzLike {
  assert(action: string, ref?: unknown): void;
}

export function patchVerificationCreateForVendors(
  verification: object,
  db: Db,
  caller: CallerLike,
  authz: AuthzLike,
): void {
  const owner = new VendorPartyOwner();
  (verification as { create: unknown }).create = async (body: CreateVerificationCaseBody) => {
    const { scope, actor } = caller.current();
    const found = await owner.findLive(db, scope.tenantId, body.partyId);
    if (found === undefined) {
      throw new NotFoundException({ code: 'not_found', message: 'Customer not found' });
    }
    const ref = {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      ownerUserId: found.ownerUserId,
      ...owner.counterparty(found.id),
      sodUserIds: [],
    };
    authz.assert('vendor.write', ref);
    authz.assert('verification.read', ref);
    const now = new Date();
    return withTx(db, scope, actor, async (tx: DbTransaction) => {
      const [existing] = await tx
        .select()
        .from(verificationCases)
        .where(
          and(
            eq(verificationCases.tenantId, scope.tenantId),
            eq(verificationCases.partyId, body.partyId),
          ),
        );
      if (existing !== undefined) {
        return { case: toVerificationCaseDto(existing), created: false };
      }
      const [row] = await tx
        .insert(verificationCases)
        .values({
          tenantId: scope.tenantId,
          partyId: body.partyId,
          partyKind: 'vendor',
          status: 'draft',
          reviewPolicy: 'case_review_v0',
          checklist: [...defaultChecklistFor('vendor')],
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return { case: toVerificationCaseDto(row!), created: true };
    });
  };
}
