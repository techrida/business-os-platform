// The documents owner policy of comment files (owner type `record_comment`, owner id = the comment id; US-113,
// unit C01). Whoever may read the parent record of a live comment may open its files; only the comment's author
// may add one, while the comment is live, at most COMMENT_ATTACHMENTS_MAX. No system path (no allowsSystemActor):
// principal() throws outside a request.
import { COMMENT_ATTACHMENTS_MAX, COMMENT_DOCUMENT_OWNER_TYPE } from '@bos/contracts';
import { documents } from '@bos/db';
import { and, eq, isNull } from 'drizzle-orm';

import { principal, type ResourceRef } from '../../platform/authz/principal';
import type { Db, DbTransaction } from '../../platform/db/db.module';
import { READ_ONLY, systemActor, withTx, type TxScope } from '../../platform/db/tx';
import type { DocumentOwnerPolicy } from '../../platform/documents/documents.ports';
import type { CommentsService } from './comments.service';

export class CommentDocumentPolicy implements DocumentOwnerPolicy {
  readonly ownerType = COMMENT_DOCUMENT_OWNER_TYPE;

  constructor(
    private readonly db: Db,
    private readonly comments: CommentsService,
  ) {}

  /**
   * The caller is named as owner once they may read the comment's parent, so every reader of the parent passes the
   * staff `documents.read` / `documents.upload` (`own`) check; who may add a file is narrowed in canAttach. Reads in
   * its own short transaction: the tables carry the tenant row rule, and the documents service may call this from
   * inside its upload transaction without handing that transaction over. A removed comment has no owner: its files
   * stay stored (a comment is removed, never deleted) but every read, upload and remove of them answers 404, as the
   * list already hides them.
   */
  async resource(scope: TxScope, ownerId: string): Promise<ResourceRef | null> {
    const p = principal();
    const readable = await withTx(
      this.db,
      scope,
      systemActor('record-comment-documents'),
      async (tx) => {
        const head = await this.comments.head(tx, scope, ownerId);
        return (
          head !== undefined &&
          head.removedAt === null &&
          (await this.comments.canReadParent(tx, p, head))
        );
      },
      READ_ONLY,
    );
    if (!readable) return null;
    return {
      tenantId: scope.tenantId,
      organizationId: scope.organizationId,
      ownerUserId: p.userId,
      sodUserIds: [],
    };
  }

  /**
   * Only the author, on a live comment, below the file limit. The row lock queues two uploads to one comment.
   * `documentId` is set when the file already exists (receiving its bytes, a new version, a remove): it is already
   * in the count, so the limit applies only to a new file.
   */
  async canAttach(
    scope: TxScope,
    ownerId: string,
    tx?: DbTransaction,
    documentId?: string,
  ): Promise<boolean> {
    if (tx === undefined) return false;
    const head = await this.comments.head(tx, scope, ownerId, { lock: true });
    if (head === undefined || head.removedAt !== null) return false;
    if (head.authorUserId !== principal().userId) return false;
    if (documentId !== undefined) return true;
    const live = await tx.$count(
      documents,
      and(
        eq(documents.tenantId, scope.tenantId),
        eq(documents.organizationId, scope.organizationId),
        eq(documents.ownerType, COMMENT_DOCUMENT_OWNER_TYPE),
        eq(documents.ownerId, ownerId),
        isNull(documents.removedAt),
      ),
    );
    return live < COMMENT_ATTACHMENTS_MAX;
  }
}
