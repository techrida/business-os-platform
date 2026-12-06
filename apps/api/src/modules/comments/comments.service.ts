// Comments on business records (US-113, unit C01): the subject registry and the four commands. Staff only. Who may
// read or add a comment follows the parent record (CommentSubject.read); the author edits, the author or a holder of
// comments.moderate removes. The record's owner and every mentioned person get an in-app notice.
import type {
  CommentDto,
  CreateCommentBody,
  EditCommentBody,
  ListCommentsQuery,
  RemoveCommentBody,
} from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import { RoleCache } from '../../platform/authz/role-cache';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import type { TxScope } from '../../platform/db/tx';
import { DocumentsService } from '../../platform/documents/documents.service';
import { NotifyService } from '../../platform/notify/notify.service';
import type { CommentSubject } from './comment-subject';
import { CommentsCaller } from './comments.caller';

/** What CommentDocumentPolicy needs of a comment. */
export interface CommentHead {
  id: string;
  subjectType: string;
  subjectId: string;
  authorUserId: string;
  removedAt: Date | null;
}

@Injectable()
export class CommentsService {
  private readonly subjects = new Map<string, CommentSubject>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly caller: CommentsCaller,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly documents: DocumentsService,
    private readonly roles: RoleCache,
  ) {}

  /** Called once per record module on init; a second subject of one type is a wiring bug. */
  registerSubject(subject: CommentSubject): void {
    if (this.subjects.has(subject.type)) {
      throw new Error(`comment subject ${subject.type} registered twice`);
    }
    if (!/^[a-z][a-z0-9_]{1,39}$/.test(subject.type)) {
      throw new Error(`comment subject type ${subject.type} is not snake_case`);
    }
    this.subjects.set(subject.type, subject);
  }

  subjectOf(type: string): CommentSubject | undefined {
    return this.subjects.get(type);
  }

  list(query: ListCommentsQuery): Promise<{ rows: CommentDto[]; total: number }> {
    void query;
    throw new Error('not implemented');
  }

  create(body: CreateCommentBody, key: string): Promise<CommentDto> {
    void [body, key];
    throw new Error('not implemented');
  }

  edit(id: string, body: EditCommentBody, key: string): Promise<CommentDto> {
    void [id, body, key];
    throw new Error('not implemented');
  }

  remove(id: string, body: RemoveCommentBody, key: string): Promise<CommentDto> {
    void [id, body, key];
    throw new Error('not implemented');
  }

  /** For CommentDocumentPolicy: the comment head in scope, or undefined. */
  head(tx: DbTransaction, scope: TxScope, id: string): Promise<CommentHead | undefined> {
    void [tx, scope, id];
    throw new Error('not implemented');
  }

  /** For CommentDocumentPolicy: may this principal read the comment's parent record. */
  canReadParent(tx: DbTransaction, principal: Principal, head: CommentHead): Promise<boolean> {
    void [tx, principal, head];
    throw new Error('not implemented');
  }
}
