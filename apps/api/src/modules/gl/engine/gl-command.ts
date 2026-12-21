import { ForbiddenException } from '@nestjs/common';

import type { Db, DbTransaction } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { withTx, type Actor, type TxScope } from '../../../platform/db/tx';

export async function runGlIdempotentCommand<T>(
  opts: {
    db: Db;
    context: { scope: TxScope; actor: Actor };
    command: string;
    key: string;
    requestBody: Record<string, unknown>;
    status: number;
    requireUser?: boolean;
  },
  work: (tx: DbTransaction, scope: TxScope, actor: Actor) => Promise<T>,
): Promise<T> {
  const { scope, actor } = opts.context;
  if (opts.requireUser && actor.kind !== 'user') {
    throw new ForbiddenException({
      code: 'forbidden',
      message: 'Forbidden',
      reason: 'no_permission',
    });
  }
  return withTx(opts.db, scope, actor, async (tx) => {
    const done = await withIdempotency(
      tx,
      {
        command: opts.command,
        key: opts.key,
        body: { ...opts.requestBody, organizationId: scope.organizationId },
      },
      async () => ({ status: opts.status, response: await work(tx, scope, actor) }),
    );
    return done.response;
  });
}
