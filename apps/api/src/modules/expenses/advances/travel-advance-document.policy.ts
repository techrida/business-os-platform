import { Inject, Injectable } from '@nestjs/common';

import type { ResourceRef } from '../../../platform/authz/principal';
import { DB, type Db, type DbTransaction } from '../../../platform/db/db.module';
import { READ_ONLY, requestTx, withTx, type TxScope } from '../../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';
import { AdvancesService } from './travel-advances.service';
import { ADVANCE_EDITABLE } from './travel-advances.rules';

export const TRAVEL_ADVANCE_OWNER_TYPE = 'travel_advance';

@Injectable()
export class TravelAdvanceOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = TRAVEL_ADVANCE_OWNER_TYPE;
  readonly uploadPermission = 'expense.claim' as const;
  readonly readPermission = 'expense.read' as const;
  readonly readPermissionOnly = true;
  readonly allowedMime = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly advances: AdvancesService,
  ) {}

  private head(scope: TxScope, ownerId: string, tx?: DbTransaction) {
    return tx
      ? this.advances.loadHead(tx, scope, ownerId, 'share')
      : withTx(
          this.db,
          scope,
          requestTx().actor,
          async (t) => this.advances.loadHead(t, scope, ownerId, null),
          READ_ONLY,
        );
  }

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const head = await this.head(scope, ownerId);
    return head ? { ...scope, ownerUserId: head.employeeUserId } : null;
  }

  async canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    const head = await this.head(scope, ownerId, tx);
    return head !== null && ADVANCE_EDITABLE.includes(head.row.status);
  }

  allowsSystemActor(): Promise<boolean> {
    return Promise.resolve(false);
  }
}
