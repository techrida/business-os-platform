import { Inject, Injectable } from '@nestjs/common';

import type { ResourceRef } from '../../../platform/authz/principal';
import { DB, type Db } from '../../../platform/db/db.module';
import type { DbTransaction, TxScope } from '../../../platform/db/tx';
import type {
  DocumentOwnerPolicy,
  UploadGrant,
} from '../../../platform/documents/documents.ports';
import { PerformanceReviewsService } from './reviews.service';

export const PERFORMANCE_REVIEW_OWNER_TYPE = 'performance_review';

@Injectable()
export class PerformanceReviewOwnerPolicy implements DocumentOwnerPolicy {
  readonly ownerType = PERFORMANCE_REVIEW_OWNER_TYPE;
  readonly readPermission = 'performance.read' as const;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly reviews: PerformanceReviewsService,
  ) {
    void this.db;
    void this.reviews;
  }

  resource(_scope: TxScope, _ownerId: string): Promise<ResourceRef | null> {
    throw new Error('not implemented');
  }

  uploadGrants(_scope: TxScope, _ownerId: string): Promise<readonly UploadGrant[] | null> {
    throw new Error('not implemented');
  }

  canAttach(_scope: TxScope, _ownerId: string, _tx?: DbTransaction): Promise<boolean> {
    throw new Error('not implemented');
  }

  allowsSystemActor(): Promise<boolean> {
    return Promise.resolve(false);
  }
}
