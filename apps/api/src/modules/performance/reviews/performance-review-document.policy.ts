import { Inject, Injectable } from '@nestjs/common';

import type { ResourceRef } from '../../../platform/authz/principal';
import { DB, type Db } from '../../../platform/db/db.module';
import {
  READ_ONLY,
  requestTx,
  withTx,
  type DbTransaction,
  type TxScope,
} from '../../../platform/db/tx';
import type { DocumentOwnerPolicy, UploadGrant } from '../../../platform/documents/documents.ports';
import { currentPrincipal } from '../../../platform/tenancy/request-context';
import { REVIEW_OPEN_STATUSES } from './review-rules';
import { seesAttachments, type ReviewViewer } from './review-visibility';
import {
  PERFORMANCE_REVIEW_OWNER_TYPE,
  PerformanceReviewsService,
  type ReviewBundle,
} from './reviews.service';

export { PERFORMANCE_REVIEW_OWNER_TYPE };

const NOBODY: ReviewViewer = {
  employeeId: null,
  isEmployee: false,
  isReviewManager: false,
  isCurrentManager: false,
  isProjectManager: false,
  readsAll: false,
  manages: false,
};

@Injectable()
export class PerformanceReviewOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = PERFORMANCE_REVIEW_OWNER_TYPE;
  readonly readPermission = 'performance.read' as const;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly reviews: PerformanceReviewsService,
  ) {}

  private async look(
    scope: TxScope,
    ownerId: string,
    tx?: DbTransaction,
  ): Promise<{ bundle: ReviewBundle; viewer: ReviewViewer; userId: string | null } | null> {
    const p = currentPrincipal();
    const run = async (t: DbTransaction) => {
      const bundle = await this.reviews.loadBundle(t, scope, ownerId, 'share');
      if (!bundle) return null;
      const viewer = p === undefined ? NOBODY : await this.reviews.viewerFor(t, scope, p, bundle);
      return { bundle, viewer, userId: p?.userId ?? null };
    };
    if (tx) return run(tx);
    return withTx(this.db, scope, requestTx().actor, run, READ_ONLY);
  }

  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const found = await this.look(scope, ownerId);
    if (!found) return null;
    const { bundle, viewer, userId } = found;
    const ownerUserId =
      seesAttachments(viewer) && !viewer.readsAll && userId !== null
        ? userId
        : bundle.employee.userId;
    return {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      ownerUserId: ownerUserId ?? null,
    };
  }

  async uploadGrants(scope: TxScope, ownerId: string): Promise<readonly UploadGrant[] | null> {
    const found = await this.look(scope, ownerId);
    if (!found) return null;
    const { bundle, viewer, userId } = found;
    const writer =
      viewer.isEmployee ||
      viewer.isReviewManager ||
      (bundle.review.managerEmployeeId === null &&
        viewer.manages &&
        viewer.readsAll &&
        viewer.employeeId !== null &&
        !viewer.isEmployee);
    const ownerUserId = writer && userId !== null ? userId : bundle.employee.userId;
    return [
      {
        action: 'performance.respond',
        ref: {
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          ownerUserId: ownerUserId ?? null,
        },
      },
    ];
  }

  async canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    const found = await this.look(scope, ownerId, tx);
    return found !== null && REVIEW_OPEN_STATUSES.includes(found.bundle.review.status);
  }

  allowsSystemActor(): Promise<boolean> {
    return Promise.resolve(false);
  }
}
