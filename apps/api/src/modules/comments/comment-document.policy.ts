// The documents owner policy of comment files (owner type `record_comment`, owner id = the comment id; US-113,
// unit C01). Whoever may read the comment's parent record may open its files; only the comment's author may add one,
// while the comment is live, at most COMMENT_ATTACHMENTS_MAX. No system path (no allowsSystemActor): principal()
// throws outside a request.
import { COMMENT_DOCUMENT_OWNER_TYPE } from '@bos/contracts';

import type { ResourceRef } from '../../platform/authz/principal';
import type { Db, DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../platform/documents/documents.ports';
import type { CommentsService } from './comments.service';

export class CommentDocumentPolicy implements DocumentOwnerPolicy {
  readonly ownerType = COMMENT_DOCUMENT_OWNER_TYPE;

  constructor(
    private readonly db: Db,
    private readonly comments: CommentsService,
  ) {}

  resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    void [scope, ownerId, this.db, this.comments];
    throw new Error('not implemented');
  }

  canAttach(scope: TxScope, ownerId: string, tx?: DbTransaction): Promise<boolean> {
    void [scope, ownerId, tx];
    throw new Error('not implemented');
  }
}
