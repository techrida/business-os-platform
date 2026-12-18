// Shared generated-PDF render sweeper primitives (worker only, controller-free).
// Consolidates failure classification, failure recording / audit-on-give-up, orphan cleanup, and Drizzle
// lock/orphan queries shared across delivery-note, purchase-order, invoice, and quotation render sweepers.
import { documents, scoped } from '@bos/db';
import { HttpException, type Logger } from '@nestjs/common';
import { and, asc, eq, exists, isNull, lt, notExists, sql } from 'drizzle-orm';

import type { Db, DbTransaction } from '../db/db.module';
import { systemActor, type Actor, type TxOptions, type TxScope } from '../db/tx';
import {
  filledVersion,
  unrefusedUpload,
  type RecordedFailure,
} from '../../modules/invoices/render/render-failures';
import { GotenbergError } from '../../modules/quotations/render/gotenberg.client';
import { DocumentLogoUnavailableError } from '../../modules/quotations/render/issuer';
import { GENERATED_ORPHAN_AFTER_MS } from '../../modules/quotations/render/render-retry';

export const GENERATED_RENDER_ABANDONED_KIND = 'abandoned';
export const GENERATED_RENDER_ORPHAN_AFTER_MS = GENERATED_ORPHAN_AFTER_MS;

/** The source rows for a render candidate are missing or incomplete. */
export class RenderSourceMissingError extends Error {
  readonly kind = 'source_missing';
  constructor(message = 'The render source has no renderable rows') {
    super(message);
    this.name = 'RenderSourceMissingError';
  }
}

type KindErrorCtor = abstract new (...args: never[]) => { kind: string };

/** A fixed word for logs and failure rows: a kind, never an error message. */
export function renderFailureKind(error: unknown, ...extraKindErrors: KindErrorCtor[]): string {
  if (error instanceof GotenbergError) return `gotenberg_${error.kind}`;
  if (
    error instanceof RenderSourceMissingError ||
    error instanceof DocumentLogoUnavailableError ||
    extraKindErrors.some((ctor) => error instanceof ctor)
  ) {
    return (error as { kind: string }).kind;
  }
  if (error instanceof HttpException) return `http_${error.getStatus()}`;
  return 'error';
}

export type RunScopedTx = <T>(
  scope: TxScope,
  actor: Actor,
  fn: (tx: DbTransaction) => Promise<T>,
  options?: TxOptions,
) => Promise<T>;

export interface GeneratedRenderAudit {
  record(
    tx: DbTransaction,
    entry: {
      action: string;
      entityType: string;
      entityId: string;
      after?: Record<string, unknown>;
    },
  ): Promise<void>;
}

export interface GeneratedRenderOrphan {
  tenantId: string;
  organizationId: string;
  documentId: string;
}

export interface GeneratedFailureHooks<TCandidate extends TxScope> {
  label: string;
  idField: string;
  idOf: (c: TCandidate) => string;
  jobPrefix: string;
  logger: Logger;
  clock: () => Date;
  runTx: RunScopedTx;
  audit: GeneratedRenderAudit;
  failureKind: (error: unknown) => string;
  discardUnfilled: (
    tx: DbTransaction,
    c: TCandidate,
    documentId: string,
    now: Date,
  ) => Promise<void>;
  recordFailure: (
    tx: DbTransaction,
    c: TCandidate,
    kind: string,
    now: Date,
  ) => Promise<RecordedFailure>;
  givenUpAudit: (
    c: TCandidate,
    recorded: RecordedFailure,
    kind: string,
  ) => {
    action: string;
    entityType: string;
    entityId: string;
    after: Record<string, unknown>;
  };
  /** When true (PO/invoice), abort counting if discarding the unfilled doc fails so orphan cleanup counts it once. */
  deferCountOnDiscardError?: boolean;
}

/** Counts one failed try in `tx` and, when that used up the last one, writes the admin entry there too. */
export async function countGeneratedRenderFailure<TCandidate extends TxScope>(
  hooks: GeneratedFailureHooks<TCandidate>,
  tx: DbTransaction,
  c: TCandidate,
  kind: string,
  now: Date,
): Promise<void> {
  const recorded = await hooks.recordFailure(tx, c, kind, now);
  if (!recorded.givenUp) return;
  await hooks.audit.record(tx, hooks.givenUpAudit(c, recorded, kind));
  hooks.logger.error(
    `${hooks.label} render given up: ${hooks.idField}=${hooks.idOf(c)} attempts=${recorded.attempts} kind=${kind}`,
  );
}

/** Records a failed try: discards any unfilled document first, then counts the failure in a separate tx. */
export async function noteGeneratedRenderFailure<TCandidate extends TxScope>(
  hooks: GeneratedFailureHooks<TCandidate>,
  c: TCandidate,
  scope: TxScope,
  kind: string,
  created: { documentId: string } | undefined,
): Promise<void> {
  const actor = systemActor(hooks.jobPrefix);
  if (created !== undefined) {
    try {
      await hooks.runTx(scope, actor, (tx) =>
        hooks.discardUnfilled(tx, c, created.documentId, hooks.clock()),
      );
    } catch (error) {
      const suffix = hooks.deferCountOnDiscardError
        ? ', leaving its count to the orphan cleanup'
        : '';
      hooks.logger.error(
        `${hooks.label} render: could not remove the failed try's document${suffix}: ${hooks.idField}=${hooks.idOf(c)} kind=${hooks.failureKind(error)}`,
      );
      if (hooks.deferCountOnDiscardError) return;
    }
  }
  try {
    await hooks.runTx(scope, actor, (tx) =>
      countGeneratedRenderFailure(hooks, tx, c, kind, hooks.clock()),
    );
  } catch (error) {
    hooks.logger.error(
      `${hooks.label} render: could not record the failure: ${hooks.idField}=${hooks.idOf(c)} kind=${hooks.failureKind(error)}`,
    );
  }
}

/** Soft-removes crashed renders' unfilled documents and counts each as `abandoned` in the same tx. */
export async function removeGeneratedRenderOrphans<TCandidate extends TxScope>(
  hooks: GeneratedFailureHooks<TCandidate>,
  orphans: readonly GeneratedRenderOrphan[],
  now: Date,
  removeOrphan: (
    tx: DbTransaction,
    o: GeneratedRenderOrphan,
    now: Date,
  ) => Promise<TCandidate | undefined>,
  actor: Actor = systemActor(hooks.jobPrefix),
): Promise<number> {
  let removed = 0;
  for (const orphan of orphans) {
    try {
      const scope: TxScope = {
        tenantId: orphan.tenantId,
        organizationId: orphan.organizationId,
      };
      const owner = await hooks.runTx(scope, actor, async (tx) => {
        const found = await removeOrphan(tx, orphan, now);
        if (found !== undefined) {
          await countGeneratedRenderFailure(hooks, tx, found, GENERATED_RENDER_ABANDONED_KIND, now);
        }
        return found;
      });
      if (owner === undefined) continue;
      hooks.logger.warn(
        `${hooks.label} render failed: ${hooks.idField}=${hooks.idOf(owner)} kind=${GENERATED_RENDER_ABANDONED_KIND}`,
      );
      removed += 1;
    } catch (error) {
      hooks.logger.error(
        `${hooks.label} render: could not remove an orphan document: document=${orphan.documentId} kind=${hooks.failureKind(error)}`,
      );
    }
  }
  return removed;
}

/** Advisory-locks one render owner and returns whether it already has a live unrefused document. */
export async function drizzleLockAndHasGeneratedDocument(
  tx: DbTransaction,
  scope: TxScope,
  opts: {
    lockKey: string;
    ownerType: string;
    ownerId: string;
    generatedOnly?: boolean;
  },
): Promise<boolean> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${opts.lockKey}))`);
  const [found] = await tx
    .select({ id: documents.id })
    .from(documents)
    .where(
      scoped(scope).where(
        documents,
        and(
          eq(documents.ownerType, opts.ownerType),
          eq(documents.ownerId, opts.ownerId),
          opts.generatedOnly ? isNull(documents.createdBy) : undefined,
          isNull(documents.removedAt),
          exists(unrefusedUpload(tx, documents.tenantId, documents.id)),
        ),
      ),
    )
    .limit(1);
  return found !== undefined;
}

/** Lists unfilled generated documents older than `cutoff` for a given `ownerType`. */
export async function drizzleGeneratedOrphans(
  db: Db | DbTransaction,
  opts: {
    ownerType: string;
    cutoff: Date;
    limit: number;
    generatedOnly?: boolean;
  },
): Promise<GeneratedRenderOrphan[]> {
  return db
    .select({
      tenantId: documents.tenantId,
      organizationId: documents.organizationId,
      documentId: documents.id,
    })
    .from(documents)
    .where(
      and(
        eq(documents.ownerType, opts.ownerType),
        opts.generatedOnly ? isNull(documents.createdBy) : undefined,
        isNull(documents.removedAt),
        lt(documents.createdAt, opts.cutoff),
        notExists(filledVersion(db, documents.tenantId, documents.id)),
      ),
    )
    .orderBy(asc(documents.createdAt))
    .limit(opts.limit);
}

/** Soft-removes one unfilled orphan document and returns its `ownerId`, or `undefined` if already filled/removed. */
export async function drizzleRemoveGeneratedOrphan(
  tx: DbTransaction,
  orphan: GeneratedRenderOrphan,
  opts: {
    ownerType: string;
    now: Date;
    generatedOnly?: boolean;
  },
): Promise<string | undefined> {
  const [removed] = await tx
    .update(documents)
    .set({ removedAt: opts.now, updatedAt: opts.now })
    .where(
      and(
        eq(documents.tenantId, orphan.tenantId),
        eq(documents.organizationId, orphan.organizationId),
        eq(documents.id, orphan.documentId),
        eq(documents.ownerType, opts.ownerType),
        opts.generatedOnly ? isNull(documents.createdBy) : undefined,
        isNull(documents.removedAt),
        notExists(filledVersion(tx, documents.tenantId, documents.id)),
      ),
    )
    .returning({ ownerId: documents.ownerId });
  return removed?.ownerId;
}
