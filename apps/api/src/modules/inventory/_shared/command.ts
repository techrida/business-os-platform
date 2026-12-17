import type { Db } from '../../../platform/db/db.module';
import { withIdempotency } from '../../../platform/db/idempotency';
import { withTx, type Actor, type DbTransaction, type TxScope } from '../../../platform/db/tx';

export interface CommandCaller {
  current(): { scope: TxScope; actor: Actor };
}

export function runIdempotentCommand<T>(
  db: Db,
  caller: CommandCaller,
  input: {
    command: string;
    key: string;
    id: string | null;
    body: unknown;
    status: number;
  },
  work: (tx: DbTransaction, scope: TxScope, actor: Actor) => Promise<T>,
): Promise<T> {
  const { scope, actor } = caller.current();
  return withTx(db, scope, actor, async (tx) => {
    const done = await withIdempotency(
      tx,
      {
        command: input.command,
        key: input.key,
        body: { id: input.id, body: input.body, organizationId: scope.organizationId },
      },
      async () => ({ status: input.status, response: await work(tx, scope, actor) }),
    );
    return done.response;
  });
}
