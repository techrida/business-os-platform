// Comments on business records (US-113, unit C01): the subject registry and the four commands. Staff only. Who may
// read or add a comment follows the parent record (CommentSubject.read); the author edits, the author or a holder of
// comments.moderate removes. The record's owner and every mentioned person get an in-app notice.
import {
  COMMENT_DOCUMENT_OWNER_TYPE,
  COMMENT_PAGE_SIZE,
  type CommentAttachment,
  type CommentDto,
  type CreateCommentBody,
  type EditCommentBody,
  type ListCommentsQuery,
  type RemoveCommentBody,
} from '@bos/contracts';
import { recordCommentMentions, recordComments, scoped, users } from '@bos/db';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import { RoleCache } from '../../platform/authz/role-cache';
import { DB, type Db, type DbTransaction } from '../../platform/db/db.module';
import { withIdempotency } from '../../platform/db/idempotency';
import { READ_ONLY, withTx, type TxScope } from '../../platform/db/tx';
import { DocumentsService, newestNonRejected } from '../../platform/documents/documents.service';
import { NotifyService } from '../../platform/notify/notify.service';
import { loadAssignmentParties } from '../leads/lead-assignee';
import type { CommentSubject } from './comment-subject';
import { CommentsCaller } from './comments.caller';
import {
  type CommentRow,
  commentNotFound,
  commentRemoved,
  forbidden,
  mentionNotAllowed,
  noticeExcerpt,
  reasonRequired,
  recordNotFound,
  staleVersion,
  toCommentDto,
  uniqueIds,
  unknownSubject,
} from './comments.rules';

const SUBJECT_TYPE = /^[a-z][a-z0-9_]{1,39}$/;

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
    if (!SUBJECT_TYPE.test(subject.type)) {
      throw new Error(`comment subject type ${subject.type} is not snake_case`);
    }
    this.subjects.set(subject.type, subject);
  }

  subjectOf(type: string): CommentSubject | undefined {
    return this.subjects.get(type);
  }

  async list(query: ListCommentsQuery): Promise<{ rows: CommentDto[]; total: number }> {
    const { scope, actor, principal } = this.staffCaller();
    const subject = this.subjectOrThrow(query.subjectType);
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        if (!(await subject.read(tx, principal, query.subjectId))) throw recordNotFound();
        const where = scoped(scope).where(
          recordComments,
          and(
            eq(recordComments.subjectType, query.subjectType),
            eq(recordComments.subjectId, query.subjectId),
          ),
        );
        const total = await tx.$count(recordComments, where);
        const rows = await tx
          .select()
          .from(recordComments)
          .where(where)
          .orderBy(asc(recordComments.createdAt), asc(recordComments.id))
          .limit(COMMENT_PAGE_SIZE)
          .offset((query.page - 1) * COMMENT_PAGE_SIZE);
        return { rows: await this.toDtos(tx, scope, principal, rows), total };
      },
      READ_ONLY,
    );
  }

  async create(body: CreateCommentBody, key: string): Promise<CommentDto> {
    const { scope, actor, principal } = this.staffCaller();
    const subject = this.subjectOrThrow(body.subjectType);
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command: 'comments.create', key, body: { body, organizationId: scope.organizationId } },
        async () => {
          if (!(await subject.read(tx, principal, body.subjectId))) throw recordNotFound();
          const mentionIds = uniqueIds(body.mentionUserIds).filter((u) => u !== principal.userId);
          await this.assertMentionsAllowed(tx, scope, subject, body.subjectId, mentionIds);
          const [row] = await tx
            .insert(recordComments)
            .values({
              ...scope,
              subjectType: body.subjectType,
              subjectId: body.subjectId,
              authorUserId: principal.userId,
              body: body.body,
            })
            .returning();
          if (row === undefined) throw new Error('comment insert returned no row');
          await this.addMentions(tx, scope, row.id, mentionIds);
          await this.audit.record(tx, {
            action: 'record_comment.added',
            entityType: 'record_comments',
            entityId: row.id,
            after: {
              subjectType: body.subjectType,
              subjectId: body.subjectId,
              mentionUserIds: mentionIds,
            },
          });
          await this.sendNotices(tx, scope, subject, row, principal, mentionIds, true);
          const [dto] = await this.toDtos(tx, scope, principal, [row]);
          return { status: 201, response: dto! };
        },
      );
      return done.response;
    });
  }

  async edit(id: string, body: EditCommentBody, key: string): Promise<CommentDto> {
    const { scope, actor, principal } = this.staffCaller();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command: 'comments.edit', key, body: { id, body, organizationId: scope.organizationId } },
        async () => {
          const row = await this.lock(tx, scope, id);
          if (row === undefined || row.authorUserId !== principal.userId) throw commentNotFound();
          const subject = this.subjects.get(row.subjectType);
          if (subject === undefined || !(await subject.read(tx, principal, row.subjectId))) {
            throw commentNotFound();
          }
          if (row.removedAt !== null) throw commentRemoved();
          if (body.expectedVersion !== row.version) throw staleVersion();
          const mentionIds = uniqueIds(body.mentionUserIds).filter((u) => u !== principal.userId);
          await this.assertMentionsAllowed(tx, scope, subject, row.subjectId, mentionIds);
          const old = (await this.mentionsOf(tx, scope, [id])).get(id) ?? [];
          const now = new Date();
          const [updated] = await tx
            .update(recordComments)
            .set({
              body: body.body,
              editedAt: now,
              version: sql`${recordComments.version} + 1`,
              updatedAt: now,
            })
            .where(scoped(scope).where(recordComments, eq(recordComments.id, id)))
            .returning();
          if (updated === undefined) throw commentNotFound();
          const gone = old.filter((u) => !mentionIds.includes(u));
          if (gone.length > 0) {
            await tx
              .delete(recordCommentMentions)
              .where(
                scoped(scope).where(
                  recordCommentMentions,
                  and(
                    eq(recordCommentMentions.commentId, id),
                    inArray(recordCommentMentions.userId, gone),
                  ),
                ),
              );
          }
          const added = mentionIds.filter((u) => !old.includes(u));
          await this.addMentions(tx, scope, id, added);
          await this.audit.record(tx, {
            action: 'record_comment.edited',
            entityType: 'record_comments',
            entityId: id,
            before: { body: row.body, mentionUserIds: old },
            after: { body: body.body, mentionUserIds: mentionIds },
          });
          await this.sendNotices(tx, scope, subject, updated, principal, added, false);
          const [dto] = await this.toDtos(tx, scope, principal, [updated]);
          return { status: 200, response: dto! };
        },
      );
      return done.response;
    });
  }

  async remove(id: string, body: RemoveCommentBody, key: string): Promise<CommentDto> {
    const { scope, actor, principal } = this.staffCaller();
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        {
          command: 'comments.remove',
          key,
          body: { id, body, organizationId: scope.organizationId },
        },
        async () => {
          const row = await this.lock(tx, scope, id);
          if (row === undefined) throw commentNotFound();
          const subject = this.subjects.get(row.subjectType);
          if (subject === undefined || !(await subject.read(tx, principal, row.subjectId))) {
            throw commentNotFound();
          }
          const isAuthor = row.authorUserId === principal.userId;
          const isModerator = principal.grants.has('comments.moderate');
          if (!isAuthor && !isModerator) throw forbidden();
          if (row.removedAt !== null) throw commentRemoved();
          if (body.expectedVersion !== row.version) throw staleVersion();
          if (!isAuthor && body.reason === undefined) throw reasonRequired();
          const now = new Date();
          const [updated] = await tx
            .update(recordComments)
            .set({
              removedAt: now,
              removedBy: principal.userId,
              removeReason: body.reason ?? null,
              version: sql`${recordComments.version} + 1`,
              updatedAt: now,
            })
            .where(scoped(scope).where(recordComments, eq(recordComments.id, id)))
            .returning();
          if (updated === undefined) throw commentNotFound();
          await this.audit.record(tx, {
            action: 'record_comment.removed',
            entityType: 'record_comments',
            entityId: id,
            after: {
              removedBy: principal.userId,
              reason: body.reason ?? null,
              byModerator: !isAuthor,
            },
          });
          const [dto] = await this.toDtos(tx, scope, principal, [updated]);
          return { status: 200, response: dto! };
        },
      );
      return done.response;
    });
  }

  /**
   * For CommentDocumentPolicy: the comment head in scope, or undefined. `lock` takes the row FOR UPDATE, so two
   * uploads to one comment queue behind each other inside the documents transaction.
   */
  async head(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
    options: { lock?: boolean } = {},
  ): Promise<CommentHead | undefined> {
    const query = tx
      .select({
        id: recordComments.id,
        subjectType: recordComments.subjectType,
        subjectId: recordComments.subjectId,
        authorUserId: recordComments.authorUserId,
        removedAt: recordComments.removedAt,
      })
      .from(recordComments)
      .where(scoped(scope).where(recordComments, eq(recordComments.id, id)));
    const [row] = options.lock === true ? await query.for('update') : await query;
    return row;
  }

  /** For CommentDocumentPolicy: may this principal read the comment's parent record. */
  async canReadParent(
    tx: DbTransaction,
    principal: Principal,
    head: CommentHead,
  ): Promise<boolean> {
    const subject = this.subjects.get(head.subjectType);
    return subject !== undefined && (await subject.read(tx, principal, head.subjectId));
  }

  private staffCaller() {
    const info = this.caller.current();
    if (info.principal.orgKind !== 'staff') throw forbidden();
    return info;
  }

  private subjectOrThrow(type: string): CommentSubject {
    const subject = this.subjects.get(type);
    if (subject === undefined) throw unknownSubject();
    return subject;
  }

  private async lock(tx: DbTransaction, scope: TxScope, id: string) {
    const [row] = await tx
      .select()
      .from(recordComments)
      .where(scoped(scope).where(recordComments, eq(recordComments.id, id)))
      .for('update');
    return row;
  }

  private async addMentions(
    tx: DbTransaction,
    scope: TxScope,
    commentId: string,
    userIds: readonly string[],
  ): Promise<void> {
    if (userIds.length === 0) return;
    await tx
      .insert(recordCommentMentions)
      .values(userIds.map((userId) => ({ ...scope, commentId, userId })));
  }

  /** Mentioned user ids per comment, in the order they were written. */
  private async mentionsOf(
    tx: DbTransaction,
    scope: TxScope,
    commentIds: readonly string[],
  ): Promise<Map<string, string[]>> {
    const byComment = new Map<string, string[]>();
    if (commentIds.length === 0) return byComment;
    const rows = await tx
      .select({ commentId: recordCommentMentions.commentId, userId: recordCommentMentions.userId })
      .from(recordCommentMentions)
      .where(
        scoped(scope).where(
          recordCommentMentions,
          inArray(recordCommentMentions.commentId, [...commentIds]),
        ),
      )
      .orderBy(asc(recordCommentMentions.createdAt), asc(recordCommentMentions.id));
    for (const { commentId, userId } of rows) {
      byComment.set(commentId, [...(byComment.get(commentId) ?? []), userId]);
    }
    return byComment;
  }

  /** Display names of `userIds` in the tenant; a user with no name shows 'Unknown user'. */
  private async namesOf(
    tx: DbTransaction,
    scope: TxScope,
    userIds: readonly string[],
  ): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    if (userIds.length === 0) return names;
    const rows = await tx
      .select({ id: users.id, displayName: users.displayName })
      .from(users)
      .where(and(inArray(users.id, [...userIds]), eq(users.tenantId, scope.tenantId)));
    for (const { id, displayName } of rows) names.set(id, displayName ?? 'Unknown user');
    return names;
  }

  /** The DTOs of `rows`: one query for mentions, one for names, one files read per live comment. */
  private async toDtos(
    tx: DbTransaction,
    scope: TxScope,
    principal: Principal,
    rows: readonly CommentRow[],
  ): Promise<CommentDto[]> {
    const mentions = await this.mentionsOf(
      tx,
      scope,
      rows.map((r) => r.id),
    );
    const userIds = new Set<string>();
    for (const r of rows) {
      userIds.add(r.authorUserId);
      if (r.removedBy !== null) userIds.add(r.removedBy);
    }
    for (const ids of mentions.values()) for (const u of ids) userIds.add(u);
    const names = await this.namesOf(tx, scope, [...userIds]);
    const attachments = new Map<string, CommentAttachment[]>();
    for (const r of rows) {
      if (r.removedAt !== null) continue;
      attachments.set(r.id, await this.cleanFiles(tx, scope, r.id));
    }
    return rows.map((r) => toCommentDto(r, names, mentions, attachments, principal));
  }

  /**
   * The comment's files that may be shown: per document the newest version that was not rejected (the rule of
   * DocumentsService.allClean), listed only when that version is clean, in upload order.
   */
  private async cleanFiles(
    tx: DbTransaction,
    scope: TxScope,
    commentId: string,
  ): Promise<CommentAttachment[]> {
    const versions = await this.documents.listForOwner(
      scope,
      COMMENT_DOCUMENT_OWNER_TYPE,
      commentId,
      tx,
    );
    const byDocument = new Map<string, typeof versions>();
    for (const v of versions)
      byDocument.set(v.documentId, [...(byDocument.get(v.documentId) ?? []), v]);
    return [...byDocument.values()]
      .map((list) => newestNonRejected(list))
      .filter((v) => v !== undefined && v.status === 'clean')
      .map((v) => v!)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((v) => ({ documentId: v.documentId, filename: v.filename, sizeBytes: v.sizeBytes }));
  }

  /** Every mentioned person must be active staff of the entity and able to read the parent record. */
  private async assertMentionsAllowed(
    tx: DbTransaction,
    scope: TxScope,
    subject: CommentSubject,
    subjectId: string,
    userIds: readonly string[],
  ): Promise<void> {
    if (userIds.length === 0) return;
    const allowed = await this.readersOf(tx, scope, subject, subjectId, userIds);
    const refused = userIds.filter((userId) => !allowed.has(userId));
    if (refused.length > 0) throw mentionNotAllowed(refused);
  }

  /** The ones of `userIds` who are active staff of the entity and may read the parent record. */
  private async readersOf(
    tx: DbTransaction,
    scope: TxScope,
    subject: CommentSubject,
    subjectId: string,
    userIds: readonly string[],
  ): Promise<Set<string>> {
    const parties = new Map(
      (await loadAssignmentParties(tx, scope, userIds)).map((p) => [p.userId, p]),
    );
    const readers = new Set<string>();
    for (const userId of userIds) {
      const party = parties.get(userId);
      if (party === undefined) continue;
      const built: Principal = {
        userId,
        zitadelUserId: '',
        tenantId: scope.tenantId,
        organizationId: scope.organizationId,
        orgKind: 'staff',
        partyId: null,
        idpOrgId: '',
        roles: party.roleKeys,
        departmentId: party.departmentId,
        level: party.level,
        status: 'active',
        // A level widens a grant to the department; with no department the grants are the staff ones
        // (live-grants.ts).
        grants: await this.roles.grantsFor(
          scope.tenantId,
          scope.organizationId,
          party.roleKeys,
          party.departmentId === null ? 'staff' : party.level,
          tx,
        ),
      };
      if (await subject.read(tx, built, subjectId)) readers.add(userId);
    }
    return readers;
  }

  /**
   * In-app notices: "New comment" to the record's owner (when `toOwner`, the owner is neither the author nor
   * mentioned, and may still read the record: an owner who lost access gets no excerpt), and "mentioned you" to each
   * of `mentionIds`. The dedupe keys make a retry silent.
   */
  private async sendNotices(
    tx: DbTransaction,
    scope: TxScope,
    subject: CommentSubject,
    row: CommentRow,
    author: Principal,
    mentionIds: readonly string[],
    toOwner: boolean,
  ): Promise<void> {
    if (!toOwner && mentionIds.length === 0) return;
    const label = await subject.label(tx, scope, row.subjectId);
    const link = subject.link(row.subjectId);
    const excerpt = noticeExcerpt(row.body);
    if (toOwner) {
      const owner = await subject.ownerUserId(tx, scope, row.subjectId);
      if (
        owner !== null &&
        owner !== author.userId &&
        !mentionIds.includes(owner) &&
        (await this.readersOf(tx, scope, subject, row.subjectId, [owner])).has(owner)
      ) {
        await this.notify.notifyUser(tx, {
          userId: owner,
          title: `New comment on ${label}`,
          body: excerpt,
          link,
          dedupeKey: `comment.added:${row.id}:${owner}`,
        });
      }
    }
    if (mentionIds.length === 0) return;
    const [named] = await tx
      .select({ displayName: users.displayName })
      .from(users)
      .where(and(eq(users.id, author.userId), eq(users.tenantId, scope.tenantId)));
    const authorName = named?.displayName ?? 'Someone';
    for (const userId of mentionIds) {
      await this.notify.notifyUser(tx, {
        userId,
        title: `${authorName} mentioned you on ${label}`,
        body: excerpt,
        link,
        dedupeKey: `comment.mentioned:${row.id}:${userId}`,
      });
    }
  }
}
