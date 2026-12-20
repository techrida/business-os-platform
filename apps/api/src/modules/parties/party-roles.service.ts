// PartyRolesService (R-3): attach a role (customer, vendor or partner) to an organization. The role owner's
// permission opens it (customer.write / vendor.write / partners.write), and attaching customer or vendor creates
// the slim role-profile row when it does not exist yet.
import { type PartyDto, type PartyRole, type Permission } from '@bos/contracts';
import { customers, partyRoles, vendors } from '@bos/db';
import { Inject, Injectable, Optional } from '@nestjs/common';

import { AuthzService } from '../../platform/authz/authz.service';
import type { Principal } from '../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { withTx, type TxScope } from '../../platform/db/tx';
import { PartiesCaller } from './parties.caller';
import {
  assertPartyStaff,
  loadPartyAliases,
  loadPartyRoles,
  loadPartyRow,
  partyNotFound,
  roleWritePermission,
  toPartyDto,
} from './parties.shared';
import { PARTIES_CLOCK } from './parties.types';

/** The permission needed to attach or create one role (R-3). */
export function rolePermissionFor(role: PartyRole): Permission {
  return roleWritePermission(role);
}

@Injectable()
export class PartyRolesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly authz: AuthzService,
    private readonly caller: PartiesCaller,
    @Optional() @Inject(PARTIES_CLOCK) private readonly clock: () => Date = () => new Date(),
  ) {}

  /** 403 unless the caller is staff and holds the role's write permission. */
  assertMayAttachRole(principal: Principal, role: PartyRole): void {
    assertPartyStaff(principal);
    this.authz.assert(rolePermissionFor(role));
  }

  /** POST /v1/parties/:id/roles: attaches `role`, creating its profile row when needed, and returns the party. */
  async attachRole(partyId: string, role: PartyRole): Promise<PartyDto> {
    const { scope, actor, principal } = this.caller.current();
    this.assertMayAttachRole(principal, role);
    const now = this.clock();
    return withTx(this.db, scope, actor, async (tx) => {
      const party = await loadPartyRow(tx, scope.tenantId, partyId, true);
      if (party === undefined) throw partyNotFound();
      await this.attachRoleInTx(tx, scope, principal, partyId, role, now);
      const roles = (await loadPartyRoles(tx, scope.tenantId, [partyId])).get(partyId) ?? [];
      const aliases = (await loadPartyAliases(tx, scope.tenantId, [partyId])).get(partyId) ?? [];
      return toPartyDto(party, roles, aliases);
    });
  }

  /**
   * The role attach of attachRole() and of party creation, inside a transaction. No permission check and no
   * idempotency: the caller decides who may write. Idempotent: an existing role or profile row is left alone.
   */
  async attachRoleInTx(
    tx: DbTransaction,
    scope: TxScope,
    actor: { userId: string },
    partyId: string,
    role: PartyRole,
    now: Date,
  ): Promise<void> {
    await tx
      .insert(partyRoles)
      .values({ tenantId: scope.tenantId, partyId, role, createdAt: now })
      .onConflictDoNothing();
    if (role === 'customer') {
      await tx
        .insert(customers)
        .values({
          id: partyId,
          tenantId: scope.tenantId,
          ownerUserId: actor.userId,
          version: 1,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing();
    }
    if (role === 'vendor') {
      await tx
        .insert(vendors)
        .values({
          id: partyId,
          tenantId: scope.tenantId,
          status: 'draft',
          ownerUserId: actor.userId,
          createdBy: actor.userId,
          version: 1,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing();
    }
  }
}
