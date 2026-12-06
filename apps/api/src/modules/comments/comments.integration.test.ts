// Integration test of comments on business records (unit C01, US-113) on a real Postgres: list and add follow the
// parent record's read reach, mentions are checked and notified, only the author edits, the author or a moderator
// removes (with a reason), every change is audited, and files hang off the comment through the documents kernel.
// Real: migrations, bos_app queries, CommentsService, AuditService, NotifyService (bell rows), RoleCache,
// DocumentsService.listForOwner, CommentDocumentPolicy and LeadCommentSubject. Faked: the caller (no HTTP request).
// Run: pnpm --filter @bos/api exec vitest run src/modules/comments/comments.integration.test.ts
import 'reflect-metadata';

import { randomUUID } from 'node:crypto';

import {
  type AccessScope,
  type CommentDto,
  CommentDtoSchema,
  type CreateCommentBody,
  type Permission,
} from '@bos/contracts';
import {
  createStaffUser,
  createTenantWithEntity,
  documents,
  documentVersions,
  leads,
} from '@bos/db';
import { createTestDatabase, type TestDatabase } from '@bos/db/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuditService } from '../../platform/audit/audit.service';
import type { Principal } from '../../platform/authz/principal';
import { AuthzService } from '../../platform/authz/authz.service';
import { RoleCache } from '../../platform/authz/role-cache';
import type { Db } from '../../platform/db/db.module';
import { systemActor, withTx, type TxScope } from '../../platform/db/tx';
import { DocumentsService } from '../../platform/documents/documents.service';
import { NotifyService } from '../../platform/notify/notify.service';
import {
  bindIdentity,
  bindPrincipal,
  runWithRequestStore,
} from '../../platform/tenancy/request-context';
import { LeadCommentSubject } from '../leads/lead.comment-subject';
import { CommentDocumentPolicy } from './comment-document.policy';
import { CommentsService } from './comments.service';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

let testDb: TestDatabase;
let appPool: Pool;
let ownerPool: Pool;
let db: Db;
let scope: TxScope;
let idpOrgId = '';
let service: CommentsService;
let policy: CommentDocumentPolicy;
let docs: DocumentsService;

/** A: author (sales). B: another salesperson. C: warehouse, cannot read leads. M: management, moderates. O: owner. */
const users = { A: '', B: '', C: '', M: '', O: '' };
const names = new Map<string, string>();
let leadId = '';
let leadLabel = '';

const ALL_LEADS: [Permission, AccessScope] = ['crm.lead.read', 'all'];
const MODERATE: [Permission, AccessScope] = ['comments.moderate', 'all'];

const current: { userId: string; orgKind: Principal['orgKind']; grants: Principal['grants'] } = {
  userId: '',
  orgKind: 'staff',
  grants: new Map(),
};

function principalNow(): Principal {
  return {
    userId: current.userId,
    zitadelUserId: `z-${current.userId}`,
    ...scope,
    orgKind: current.orgKind,
    partyId: current.orgKind === 'staff' ? null : randomUUID(),
    idpOrgId,
    roles: [],
    departmentId: null,
    status: 'active',
    grants: current.grants,
  };
}

const caller = {
  current: () => ({
    scope,
    actor: { kind: 'user' as const, id: current.userId, correlationId: `test-${randomUUID()}` },
    principal: principalNow(),
  }),
};

function as(userId: string, ...grants: [Permission, AccessScope][]): void {
  current.userId = userId;
  current.orgKind = 'staff';
  current.grants = new Map(grants);
}

/** Runs fn as the HTTP request of the current caller, as the tenancy interceptor binds it (for principal()). */
function inRequest<T>(fn: () => Promise<T>): Promise<T> {
  const p = principalNow();
  return runWithRequestStore('it-comments', () => {
    bindIdentity({
      tenantId: p.tenantId,
      organizationId: p.organizationId,
      orgKind: p.orgKind,
      partyId: p.partyId,
      idpOrgId: p.idpOrgId,
      userId: p.zitadelUserId,
      roles: p.roles,
      departmentId: p.departmentId,
      tokenExp: Math.floor(Date.now() / 1000) + 300,
    });
    bindPrincipal(p);
    return fn();
  });
}

const body = (overrides: Partial<CreateCommentBody> = {}): CreateCommentBody => ({
  subjectType: 'lead',
  subjectId: leadId,
  body: 'Called the customer, they want a call back on Monday.',
  mentionUserIds: [],
  ...overrides,
});

async function add(overrides: Partial<CreateCommentBody> = {}, key = randomUUID()) {
  return service.create(body(overrides), key);
}

async function auditOf(id: string, action: string) {
  const { rows } = await ownerPool.query<{ before: unknown; after: unknown }>(
    `SELECT before, after FROM audit.audit_events
      WHERE tenant_id = $1 AND entity_type = 'record_comments' AND entity_id = $2 AND action = $3`,
    [scope.tenantId, id, action],
  );
  return rows;
}

async function noticesOf(userId: string, commentId: string) {
  const { rows } = await ownerPool.query<{ title: string; dedupe_key: string; link: string }>(
    `SELECT title, dedupe_key, link FROM app.notifications
      WHERE tenant_id = $1 AND user_id = $2 AND dedupe_key LIKE $3`,
    [scope.tenantId, userId, `%:${commentId}:%`],
  );
  return rows;
}

async function commentCount(): Promise<number> {
  const { rows } = await ownerPool.query<{ n: string }>(
    'SELECT count(*) AS n FROM app.record_comments WHERE tenant_id = $1',
    [scope.tenantId],
  );
  return Number(rows[0]?.n ?? 0);
}

/** A kernel document of the comment (sales-orders.integration.test.ts seedDocument). */
async function seedDocument(commentId: string): Promise<string> {
  const [row] = await withTx(db, scope, systemActor('test'), (tx) =>
    tx
      .insert(documents)
      .values({ ...scope, ownerType: 'record_comment', ownerId: commentId })
      .returning({ id: documents.id }),
  );
  return row!.id;
}

/** `seedDocument` with one version of `status` (infectedDocument of the same file, any status). */
async function documentWith(
  commentId: string,
  status: 'clean' | 'infected',
  filename: string,
): Promise<string> {
  const id = await seedDocument(commentId);
  await withTx(db, scope, systemActor('test'), (tx) =>
    tx.insert(documentVersions).values({
      ...scope,
      documentId: id,
      version: 1,
      filename,
      declaredMime: 'application/pdf',
      sizeBytes: 1024,
      storageKey: `${scope.tenantId}/${randomUUID()}`,
      status,
    }),
  );
  return id;
}

const expectHttp = (status: number, code?: string): object => {
  const response: unknown = expect.objectContaining({ code });
  const shape: object = expect.objectContaining(
    code === undefined ? { status } : { status, response },
  ) as object;
  return shape;
};

beforeAll(async () => {
  testDb = await createTestDatabase();
  // The no-RLS test role: the services read outside a request here, where row-level security shows no row (X-T06).
  appPool = new Pool({ connectionString: testDb.appNoRlsUrl, max: 6 });
  ownerPool = new Pool({ connectionString: testDb.ownerUrl, max: 1 });
  db = drizzle({ client: appPool });

  const tenant = await createTenantWithEntity(appPool);
  scope = { tenantId: tenant.tenantId, organizationId: tenant.organizationId };
  idpOrgId = tenant.idpOrgId;
  const staff = (roleKeys: string[]) =>
    createStaffUser(appPool, { ...scope, idpOrgId, roleKeys }).then((u) => u.userId);
  users.A = await staff(['sales']);
  users.B = await staff(['sales']);
  users.C = await staff(['warehouse']);
  users.M = await staff(['management']);
  users.O = await staff(['sales']);
  const { rows } = await ownerPool.query<{ id: string; display_name: string | null }>(
    'SELECT id, display_name FROM app.users WHERE tenant_id = $1',
    [scope.tenantId],
  );
  for (const r of rows) names.set(r.id, r.display_name ?? 'Unknown user');

  leadId = await withTx(db, scope, systemActor('test'), async (tx) => {
    const [row] = await tx
      .insert(leads)
      .values({
        ...scope,
        number: 'LD-2026-0142',
        title: 'Website for Acme',
        source: 'referral',
        companyName: 'Acme Pvt. Ltd.',
        contactName: 'Sita Rai',
        ownerUserId: users.O,
      })
      .returning({ id: leads.id });
    return row!.id;
  });
  leadLabel = 'LD-2026-0142 Website for Acme';

  const notify = new NotifyService(db, {} as never, {} as never, {} as never);
  docs = new DocumentsService(
    db,
    {} as never,
    {} as never,
    {} as never,
    new AuthzService(db, new RoleCache(db)),
    new AuditService(db),
  );
  service = new CommentsService(db, caller, new AuditService(db), notify, docs, new RoleCache(db));
  service.registerSubject(new LeadCommentSubject());
  policy = new CommentDocumentPolicy(db, service);
  docs.registerOwner(policy);
});

beforeEach(() => as(users.A, ALL_LEADS));

afterAll(async () => {
  await appPool?.end();
  await ownerPool?.end();
  await testDb?.drop();
});

describe('list and add follow the parent record', () => {
  it('adds a comment on a lead and lists it oldest first', async () => {
    const first = await add({ body: 'First' });
    const second = await add({ body: 'Second' });
    // Another record's comment never shows on this lead.
    const { rows, total } = await service.list({ subjectType: 'lead', subjectId: leadId, page: 1 });
    const ours = rows.filter((r) => r.id === first.id || r.id === second.id);
    expect(ours.map((r) => r.body)).toEqual(['First', 'Second']);
    expect(total).toBe(rows.length);
    for (const r of rows) expect(CommentDtoSchema.parse(r)).toEqual(r);
    expect(first.author).toEqual({ id: users.A, displayName: names.get(users.A) });
    expect(first.author.displayName).not.toBe('');
    expect(first).toMatchObject({ canEdit: true, canRemove: true, version: 1, editedAt: null });
  });

  it('refuses a portal caller with 403', async () => {
    current.orgKind = 'customer';
    await expect(
      service.list({ subjectType: 'lead', subjectId: leadId, page: 1 }),
    ).rejects.toMatchObject(expectHttp(403, 'forbidden'));
    await expect(add()).rejects.toMatchObject(expectHttp(403, 'forbidden'));
  });

  it('answers 404 when the parent is out of reach', async () => {
    as(users.B, ['crm.lead.read', 'own']);
    await expect(
      service.list({ subjectType: 'lead', subjectId: leadId, page: 1 }),
    ).rejects.toMatchObject(expectHttp(404, 'not_found'));
    const before = await commentCount();
    await expect(add()).rejects.toMatchObject(expectHttp(404, 'not_found'));
    expect(await commentCount()).toBe(before);
    await expect(
      service.list({ subjectType: 'widget', subjectId: leadId, page: 1 }),
    ).rejects.toMatchObject(expectHttp(400, 'unknown_comment_subject'));
  });
});

describe('mentions and notices', () => {
  it('refuses a mention of someone who cannot read the record', async () => {
    const before = await commentCount();
    const refusal: unknown = await add({ mentionUserIds: [users.M, users.C] }).catch(
      (e: unknown) => e,
    );
    expect(refusal).toMatchObject(expectHttp(400, 'mention_not_allowed'));
    expect(refusal).toMatchObject({ response: { details: { userIds: [users.C] } } });
    expect(await commentCount()).toBe(before);
  });

  it('notifies the owner and each mentioned colleague once', async () => {
    const key = randomUUID();
    const dto = await add({ mentionUserIds: [users.M, users.M, users.A] }, key);
    expect(dto.mentions).toEqual([{ id: users.M, displayName: names.get(users.M) }]);
    expect(await noticesOf(users.O, dto.id)).toEqual([
      {
        title: `New comment on ${leadLabel}`,
        dedupe_key: `comment.added:${dto.id}:${users.O}`,
        link: `/leads/${leadId}`,
      },
    ]);
    expect(await noticesOf(users.M, dto.id)).toEqual([
      {
        title: `${names.get(users.A)} mentioned you on ${leadLabel}`,
        dedupe_key: `comment.mentioned:${dto.id}:${users.M}`,
        link: `/leads/${leadId}`,
      },
    ]);
    expect(await noticesOf(users.A, dto.id)).toEqual([]);
    const replay = await add({ mentionUserIds: [users.M, users.M, users.A] }, key);
    expect(replay.id).toBe(dto.id);
    expect(await noticesOf(users.O, dto.id)).toHaveLength(1);
    expect(await noticesOf(users.M, dto.id)).toHaveLength(1);
  });

  it('an owner who cannot read the record gets no notice', async () => {
    // C (warehouse) holds no lead read grant, as the mention refusal above shows.
    const ownedByC = await withTx(db, scope, systemActor('test'), async (tx) => {
      const [row] = await tx
        .insert(leads)
        .values({
          ...scope,
          number: 'LD-2026-0143',
          title: 'Racking for the depot',
          source: 'referral',
          companyName: 'Acme Pvt. Ltd.',
          contactName: 'Sita Rai',
          ownerUserId: users.C,
        })
        .returning({ id: leads.id });
      return row!.id;
    });
    const dto = await add({ subjectId: ownedByC });
    expect(await noticesOf(users.C, dto.id)).toEqual([]);
  });
});

describe('only the author edits', () => {
  it('only the author edits, and the old body is audited', async () => {
    const dto = await add({ body: 'Old text' });
    as(users.B, ALL_LEADS);
    await expect(
      service.edit(
        dto.id,
        { body: 'Hijack', mentionUserIds: [], expectedVersion: 1 },
        randomUUID(),
      ),
    ).rejects.toMatchObject(expectHttp(404, 'not_found'));
    as(users.A, ALL_LEADS);
    const edited = await service.edit(
      dto.id,
      { body: 'New text', mentionUserIds: [users.M], expectedVersion: 1 },
      randomUUID(),
    );
    expect(edited).toMatchObject({ body: 'New text', version: 2 });
    expect(edited.editedAt).not.toBeNull();
    expect(edited.mentions.map((m) => m.id)).toEqual([users.M]);
    const audit = await auditOf(dto.id, 'record_comment.edited');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      before: { body: 'Old text', mentionUserIds: [] },
      after: { body: 'New text', mentionUserIds: [users.M] },
    });
    // A new mention on edit is notified; the owner is not told again.
    expect(await noticesOf(users.M, dto.id)).toHaveLength(1);
    expect(await noticesOf(users.O, dto.id)).toHaveLength(1);
  });

  it('stale version and replayed key', async () => {
    const dto = await add();
    await service.edit(
      dto.id,
      { body: 'Once', mentionUserIds: [], expectedVersion: 1 },
      randomUUID(),
    );
    await expect(
      service.edit(dto.id, { body: 'Twice', mentionUserIds: [], expectedVersion: 1 }, randomUUID()),
    ).rejects.toMatchObject(expectHttp(409, 'conflict'));
    const before = await commentCount();
    const key = randomUUID();
    const [one, two] = [await add({ body: 'Same' }, key), await add({ body: 'Same' }, key)];
    expect(two.id).toBe(one.id);
    expect(await commentCount()).toBe(before + 1);
  });
});

describe('remove by author or moderator with a reason', () => {
  it('the author removes without a reason', async () => {
    const dto = await add({ mentionUserIds: [users.M] });
    const removed = await service.remove(dto.id, { expectedVersion: 1 }, randomUUID());
    expect(removed).toMatchObject({
      body: null,
      mentions: [],
      canEdit: false,
      canRemove: false,
      removedByName: names.get(users.A),
      version: 2,
    });
    expect(removed.removedAt).not.toBeNull();
    expect(await auditOf(dto.id, 'record_comment.removed')).toEqual([
      { before: null, after: { removedBy: users.A, reason: null, byModerator: false } },
    ]);
    await expect(
      service.remove(dto.id, { expectedVersion: 2 }, randomUUID()),
    ).rejects.toMatchObject(expectHttp(409, 'comment_removed'));
    await expect(
      service.edit(dto.id, { body: 'Back', mentionUserIds: [], expectedVersion: 2 }, randomUUID()),
    ).rejects.toMatchObject(expectHttp(409, 'comment_removed'));
    // The list keeps the removed comment, without its body.
    const { rows } = await service.list({ subjectType: 'lead', subjectId: leadId, page: 1 });
    expect(rows.find((r) => r.id === dto.id)).toMatchObject({ body: null, mentions: [] });
  });

  it("a moderator removes someone else's comment only with a reason", async () => {
    const dto = await add();
    as(users.M, ALL_LEADS, MODERATE);
    await expect(
      service.remove(dto.id, { expectedVersion: 1 }, randomUUID()),
    ).rejects.toMatchObject(expectHttp(400, 'remove_reason_required'));
    const removed = await service.remove(
      dto.id,
      { expectedVersion: 1, reason: 'Wrong customer' },
      randomUUID(),
    );
    expect(removed).toMatchObject({ body: null, removedByName: names.get(users.M) });
    expect(await auditOf(dto.id, 'record_comment.removed')).toEqual([
      {
        before: null,
        after: { removedBy: users.M, reason: 'Wrong customer', byModerator: true },
      },
    ]);
  });

  it('a reader who is not author or moderator cannot remove', async () => {
    const dto = await add();
    as(users.B, ALL_LEADS);
    await expect(
      service.remove(dto.id, { expectedVersion: 1, reason: 'No' }, randomUUID()),
    ).rejects.toMatchObject(expectHttp(403, 'forbidden'));
  });
});

describe('attachments are uploaded to the comment and listed when clean', () => {
  const canAttach = (commentId: string) =>
    inRequest(() =>
      withTx(db, scope, systemActor('test'), (tx) => policy.canAttach(scope, commentId, tx)),
    );

  it('the author attaches a file to a live comment, at most five', async () => {
    const dto = await add();
    expect(await canAttach(dto.id)).toBe(true);
    expect(await inRequest(() => policy.resource(scope, dto.id))).toEqual({
      ...scope,
      ownerUserId: users.A,
      sodUserIds: [],
    });
    as(users.B, ALL_LEADS);
    expect(await canAttach(dto.id)).toBe(false);
    as(users.B, ['crm.lead.read', 'own']);
    expect(await inRequest(() => policy.resource(scope, dto.id))).toBeNull();

    as(users.A, ALL_LEADS);
    const full = await add();
    const files: string[] = [];
    for (let i = 0; i < 5; i += 1) files.push(await seedDocument(full.id));
    expect(await canAttach(full.id)).toBe(false);
    // The fifth file still receives its bytes, and any of the five can be removed (documentId given).
    expect(
      await inRequest(() =>
        withTx(db, scope, systemActor('test'), (tx) =>
          policy.canAttach(scope, full.id, tx, files[4]),
        ),
      ),
    ).toBe(true);

    await service.remove(dto.id, { expectedVersion: 1 }, randomUUID());
    expect(await canAttach(dto.id)).toBe(false);
  });

  it('a file that is not clean is never listed', async () => {
    const dto = await add();
    const clean = await documentWith(dto.id, 'clean', 'quote.pdf');
    await documentWith(dto.id, 'infected', 'eicar.pdf');
    const listed = async (): Promise<CommentDto | undefined> =>
      (await service.list({ subjectType: 'lead', subjectId: leadId, page: 1 })).rows.find(
        (r) => r.id === dto.id,
      );
    expect((await listed())?.attachments).toEqual([
      { documentId: clean, filename: 'quote.pdf', sizeBytes: 1024 },
    ]);
    await service.remove(dto.id, { expectedVersion: 1 }, randomUUID());
    expect((await listed())?.attachments).toEqual([]);
  });

  it("a removed comment's files are gone: download and attach answer 404", async () => {
    as(users.A, ALL_LEADS, ['documents.read', 'all'], ['documents.upload', 'all']);
    const dto = await add();
    const file = await documentWith(dto.id, 'clean', 'site-photo.pdf');
    const {
      rows: [version],
    } = await ownerPool.query<{ id: string }>(
      'SELECT id FROM app.document_versions WHERE document_id = $1',
      [file],
    );
    expect((await inRequest(() => docs.get(scope, file))).id).toBe(file);

    await service.remove(dto.id, { expectedVersion: 1 }, randomUUID());
    // Removal keeps the rows (a comment is removed, never deleted) and hides its files from everyone.
    await expect(inRequest(() => docs.get(scope, file))).rejects.toMatchObject(expectHttp(404));
    await expect(inRequest(() => docs.issueLink(scope, version!.id, file))).rejects.toMatchObject(
      expectHttp(404),
    );
    await expect(inRequest(() => policy.resource(scope, dto.id))).resolves.toBeNull();
    const { rows } = await ownerPool.query<{ removed_at: Date | null }>(
      'SELECT removed_at FROM app.documents WHERE id = $1',
      [file],
    );
    expect(rows).toEqual([{ removed_at: null }]);
  });
});
