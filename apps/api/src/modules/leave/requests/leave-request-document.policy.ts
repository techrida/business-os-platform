import { Inject, Injectable } from '@nestjs/common';
import type { ResourceRef } from '../../../platform/authz/can';
import {
  requestTx,
  withTx,
  READ_ONLY,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';
import { DB, type Db } from '../../../platform/db/db.module';
import { DocumentsService } from '../../../platform/documents/documents.service';
import type { DocumentOwnerPolicy } from '../../../platform/documents/documents.ports';
import { RetentionService } from '../../people-retention/retention.service';
import { retentionNotSet, LEAVE_EDITABLE } from './leave-requests.rules';
import { LeaveRequestsService } from './leave-requests.service';

export const LEAVE_REQUEST_OWNER_TYPE = 'leave_request';
export const LEAVE_EVIDENCE_MIME: readonly string[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
];

@Injectable()
export class LeaveRequestOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = LEAVE_REQUEST_OWNER_TYPE;
  readonly uploadPermission = 'leave.request';
  readonly readPermission = 'leave.sensitive.read';
  readonly allowedMime = LEAVE_EVIDENCE_MIME;
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly requests: LeaveRequestsService,
    private readonly retention: RetentionService,
  ) {}
  private run<T>(
    scope: TxScope,
    tx: DbTransaction | undefined,
    fn: (tx: DbTransaction) => Promise<T>,
  ): Promise<T> {
    return tx ? fn(tx) : withTx(this.db, scope, requestTx().actor, fn, READ_ONLY);
  }
  resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    return this.run(scope, undefined, async (tx) => {
      const h = await this.requests.loadHead(tx, scope, ownerId, null);
      return h
        ? {
            tenantId: scope.tenantId,
            organizationId: scope.organizationId,
            ownerUserId: h.employeeUserId,
          }
        : null;
    });
  }
  canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    return this.run(scope, tx, async (t) => {
      const h = await this.requests.loadHead(t, scope, ownerId, tx ? 'share' : null);
      if (!h || !LEAVE_EDITABLE.includes(h.row.status as never)) return false;
      if (!(await this.retention.isSet(t, scope, 'leave_evidence'))) throw retentionNotSet();
      return true;
    });
  }
  allowsSystemActor(): Promise<boolean> {
    return Promise.resolve(false);
  }
}
