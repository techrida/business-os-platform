import { randomUUID } from 'node:crypto';

import { glBooks, postingRuns, scoped } from '@bos/db';
import { CoreConfig } from '../../../../platform/config/config';
import { AuditService } from '../../../../platform/audit/audit.service';
import { TenantRunner } from '../../../../platform/db/db.module';
import { systemActor, withTx } from '../../../../platform/db/tx';
import { UserDirectory } from '../../../../platform/authz/user-directory';
import { NotifyService } from '../../../../platform/notify/notify.service';
import { ExampleConfigRegistry } from '../../engine/example-config.registry';
import { PostingGateRegistry } from '../../engine/posting-gate.registry';
import { GlTieOutService } from '../gl-tie-out.service';
import { BooksTieOuts } from '../books-tie-outs';
import { GlBooksService } from '../gl-books.service';
import { GlRebuildService } from '../gl-rebuild.service';
import { AdviserSignoffsService } from '../adviser-signoffs.service';
import { GlExceptionsService } from '../gl-exceptions.service';
import type { LoaderHarness, World } from '../../loaders/test/harness';
import { vi } from 'vitest';

export function bootBooks(h: LoaderHarness, w: World) {
  const queue = { add: vi.fn(() => Promise.resolve(undefined)) };
  const audit = new AuditService(h.db);
  const notify = new NotifyService(h.db, {} as CoreConfig, h.moduleRef.get(UserDirectory), {
    add: vi.fn(() => Promise.resolve(undefined)),
  } as never);
  const tieOuts = new GlTieOutService(h.tieOutRegistry);
  const booksTieOuts = new BooksTieOuts(
    h.tieOutRegistry,
    h.poster,
    h.moduleRef.get(PostingGateRegistry),
  );
  if (!h.tieOutRegistry.get('T1')) booksTieOuts.onModuleInit();
  const rebuild = new GlRebuildService(
    h.moduleRef.get(TenantRunner),
    h.poster,
    tieOuts,
    notify,
    audit,
    queue as never,
  );
  const caller = {
    current: () => ({ scope: w.scope, actor: w.user, principal: {} }),
  } as never;
  const books = new GlBooksService(
    h.db,
    caller,
    audit,
    h.poster,
    rebuild,
    h.moduleRef.get(ExampleConfigRegistry),
    tieOuts,
  );
  const signoffs = new AdviserSignoffsService(
    h.db,
    caller,
    audit,
    h.moduleRef.get(ExampleConfigRegistry),
  );
  const exceptions = new GlExceptionsService(h.db, caller, audit, h.poster);
  return Promise.resolve({ books, rebuild, tieOuts, signoffs, exceptions, queue });
}

export async function setBooks(
  h: LoaderHarness,
  w: World,
  patch: Partial<typeof glBooks.$inferInsert>,
): Promise<void> {
  await withTx(h.db, w.scope, systemActor('books-test'), async (tx) => {
    await tx
      .insert(glBooks)
      .values({ ...w.scope })
      .onConflictDoNothing();
    await tx
      .update(glBooks)
      .set({ ...patch, updatedAt: new Date() })
      .where(scoped(w.scope).where(glBooks));
  });
}

export async function addRun(
  h: LoaderHarness,
  w: World,
  input: {
    kind?: 'rebuild' | 'go_live';
    generation: number;
    status?: 'running' | 'clean' | 'not_clean' | 'failed';
  },
) {
  const [row] = await withTx(h.db, w.scope, systemActor('books-test'), (tx) =>
    tx
      .insert(postingRuns)
      .values({
        ...w.scope,
        kind: input.kind ?? 'rebuild',
        generation: input.generation,
        startedBy: w.user.id,
        ...(input.status && input.status !== 'running'
          ? { status: input.status, finishedAt: new Date() }
          : {}),
      })
      .returning(),
  );
  if (!row) throw new Error('posting run was not created');
  return row;
}

export function testId(): string {
  return randomUUID();
}
