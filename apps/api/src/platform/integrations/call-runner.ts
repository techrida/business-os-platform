// Runs queued outbound calls for one tenant: reclaim stale claims, claim due calls, run each between transactions,
// record the result, and tell the Founder and the operator when calls die. Shape of outbox.drainer.ts: a claim
// transaction with SKIP LOCKED, the adapter call outside any transaction, then one finish transaction per call whose
// update carries the claim guard (status running, attempts and claimed_at of this claim), so a late runner never
// overwrites a call another runner reclaimed.
import {
  type INTEGRATION_CALL_STATUSES,
  integrationCalls,
  integrationConnections,
  scoped,
} from '@bos/db';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { and, eq, lt, sql } from 'drizzle-orm';
import { ZodError } from 'zod';

import { AlertsService } from '../alerts/alerts.service';
import { DB, type Db, type DbTransaction } from '../db/db.module';
import {
  type Actor,
  READ_ONLY,
  systemActor,
  type TxScope,
  UNAUDITED_WRITE,
  withTx,
} from '../db/tx';
import { OutboundUrlRefusedError } from '../net/outbound-url.guard';
import { NotifyService } from '../notify/notify.service';
import { AdapterPermanentError, type AdapterContext } from './adapter';
import { AdapterRegistry } from './adapter-registry';
import { IntegrationSecrets } from './integration-secrets';
import {
  CLAIM_BATCH,
  ERROR_AFTER_DEAD_CALLS,
  INTEGRATIONS_CALL_ACTOR,
  STALE_CLAIM_MIN,
} from './integrations.constants';
import {
  adapterContext,
  backoffMinutes,
  type ConnectionRow,
  redact,
  secretStringsOf,
  summarize,
} from './integrations.rules';
import { outboundFetch } from './outbound-fetch';

export const INTEGRATIONS_CLOCK = Symbol('INTEGRATIONS_CLOCK');

type CallStatus = (typeof INTEGRATION_CALL_STATUSES)[number];

export interface CallRunResult {
  claimed: number;
  succeeded: number;
  retried: number;
  dead: number;
  /** Calls per status in this tenant after the run, for the gauge. */
  counts: Record<CallStatus, number>;
}

interface ClaimedRow extends Record<string, unknown> {
  id: string;
  organization_id: string;
  connection_id: string;
  operation: string;
  attempts: number;
  max_attempts: number;
  input_ciphertext: Buffer | null;
}

interface SpentRow extends Record<string, unknown> {
  id: string;
  organization_id: string;
  connection_id: string;
  operation: string;
}

type Outcome =
  | { kind: 'succeeded'; output: unknown; externalRef: string | null }
  | { kind: 'retry'; message: string }
  | { kind: 'dead'; message: string };

/** A dead call the operator hears about once every finish transaction has committed. */
interface DeadCall {
  callId: string;
  connectionId: string;
  name: string;
  operation: string;
  wentToError: boolean;
  scope: TxScope;
}

const SPENT_MESSAGE = 'runner stopped while running, no attempts left';

@Injectable()
export class IntegrationCallRunner {
  private readonly logger = new Logger(IntegrationCallRunner.name);
  private readonly clock: () => Date;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly registry: AdapterRegistry,
    private readonly secrets: IntegrationSecrets,
    private readonly notify: NotifyService,
    private readonly alerts: AlertsService,
    /** Injected in tests; default () => new Date(). */
    @Optional() @Inject(INTEGRATIONS_CLOCK) clock?: () => Date,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  /** One pass for one tenant: reclaim stale claims, claim due calls, run each, record the result. */
  async runTenant(scope: TxScope): Promise<CallRunResult> {
    // No keyring: fail the job before claiming, so no queued call is used up (manual step x-s06, item 3).
    this.secrets.assertReady();
    const now = this.clock();
    const actor = systemActor(INTEGRATIONS_CALL_ACTOR);
    const at = now.toISOString();
    const staleBefore = new Date(now.getTime() - STALE_CLAIM_MIN * 60_000);

    // Step 1. Only app.integration_calls is written here, and it has no audit trigger.
    const { claimed, spent } = await withTx(
      this.db,
      scope,
      actor,
      async (tx) => {
        // A stale claim with attempts left goes back to the queue. One with none left is finished per row below,
        // together with its connection's counter, so the two can never be split by a crash.
        await tx.execute(sql`
          UPDATE app.integration_calls
             SET status = 'queued', claimed_at = NULL, next_attempt_at = ${at}::timestamptz
           WHERE tenant_id = ${scope.tenantId}::uuid AND direction = 'out' AND status = 'running'
             AND attempts < max_attempts
             AND claimed_at < ${at}::timestamptz - (${STALE_CLAIM_MIN}::int * interval '1 minute')`);
        const spentRows = await tx.execute<SpentRow>(sql`
          SELECT id, organization_id, connection_id, operation FROM app.integration_calls
           WHERE tenant_id = ${scope.tenantId}::uuid AND direction = 'out' AND status = 'running'
             AND attempts >= max_attempts
             AND claimed_at < ${at}::timestamptz - (${STALE_CLAIM_MIN}::int * interval '1 minute')`);
        const claimedRows = await tx.execute<ClaimedRow>(sql`
          UPDATE app.integration_calls
             SET status = 'running', claimed_at = ${at}::timestamptz, attempts = attempts + 1
           WHERE id IN (
             SELECT id FROM app.integration_calls
              WHERE tenant_id = ${scope.tenantId}::uuid AND direction = 'out' AND status = 'queued'
                AND next_attempt_at <= ${at}::timestamptz
              ORDER BY next_attempt_at
              LIMIT ${CLAIM_BATCH}
              FOR UPDATE SKIP LOCKED)
          RETURNING id, organization_id, connection_id, operation, attempts, max_attempts, input_ciphertext`);
        return { claimed: claimedRows.rows, spent: spentRows.rows };
      },
      UNAUDITED_WRITE,
    );

    const result: CallRunResult = {
      claimed: claimed.length,
      succeeded: 0,
      retried: 0,
      dead: 0,
      counts: { queued: 0, running: 0, succeeded: 0, dead: 0 },
    };
    const deadCalls: DeadCall[] = [];

    // Steps 2 and 3: each claimed call runs between transactions, then finishes in its own.
    for (const row of claimed) {
      const rowScope = { tenantId: scope.tenantId, organizationId: row.organization_id };
      try {
        const claim = await this.renewClaim(rowScope, actor, row, now);
        if (claim === null) continue; // no longer ours: the reclaim or dead sweep of another runner has it
        const { outcome, connection } = await this.run(rowScope, actor, row);
        // The back-off and the finish time count from when this call ended, not from the batch claim.
        const endedAt = new Date(Math.max(this.clock().getTime(), claim.getTime()));
        const finished = await withTx(this.db, rowScope, actor, (tx) =>
          this.finish(tx, rowScope, row, claim, endedAt, outcome),
        );
        if (finished === null) continue; // another runner reclaimed the call
        if (outcome.kind === 'succeeded') result.succeeded += 1;
        else if (outcome.kind === 'retry') result.retried += 1;
        else {
          result.dead += 1;
          deadCalls.push({
            callId: row.id,
            connectionId: row.connection_id,
            name: finished.name ?? connection?.name ?? row.connection_id,
            operation: row.operation,
            wentToError: finished.wentToError,
            scope: rowScope,
          });
        }
      } catch (error) {
        // The row stays `running` and is reclaimed after STALE_CLAIM_MIN.
        this.logger.error(
          `integrations.call ${row.id} could not be finished: ${error instanceof Error ? error.name : 'error'}`,
        );
      }
    }

    // Step 3b: a stale claim with no attempts left goes dead with its connection's counter in one transaction.
    for (const row of spent) {
      const rowScope = { tenantId: scope.tenantId, organizationId: row.organization_id };
      try {
        const done = await withTx(this.db, rowScope, actor, async (tx) => {
          const [updated] = await tx
            .update(integrationCalls)
            .set({ status: 'dead', finishedAt: now, claimedAt: null, error: SPENT_MESSAGE })
            .where(
              and(
                scoped(rowScope).where(integrationCalls, eq(integrationCalls.id, row.id)),
                eq(integrationCalls.status, 'running'),
                sql`${integrationCalls.attempts} >= ${integrationCalls.maxAttempts}`,
                lt(integrationCalls.claimedAt, staleBefore),
              ),
            )
            .returning({ id: integrationCalls.id });
          if (updated === undefined) return null;
          return this.connectionFailed(tx, rowScope, row.connection_id, row.id, SPENT_MESSAGE);
        });
        if (done === null) continue;
        result.dead += 1;
        deadCalls.push({
          callId: row.id,
          connectionId: row.connection_id,
          name: done.name ?? row.connection_id,
          operation: row.operation,
          wentToError: done.wentToError,
          scope: rowScope,
        });
      } catch (error) {
        this.logger.error(
          `integrations.call ${row.id} could not be finished: ${error instanceof Error ? error.name : 'error'}`,
        );
      }
    }

    // Step 4: raise never throws and opens its own transaction, so it runs only after every finish committed.
    for (const dead of deadCalls) {
      await this.alerts.raise(dead.scope, {
        rule: 'integrations.dead',
        message: `Connection ${dead.name}: a call (${dead.operation}) failed every retry.`,
        dedupeKey: `integrations.dead:${dead.callId}`,
        correlationId: actor.correlationId,
      });
      if (dead.wentToError) {
        await this.alerts.raise(dead.scope, {
          rule: 'integrations.dead',
          message: `Connection ${dead.name} moved to error: ${ERROR_AFTER_DEAD_CALLS} calls in a row failed.`,
          dedupeKey: `integrations.error:${dead.connectionId}:${dead.callId}`,
          correlationId: actor.correlationId,
        });
      }
    }

    // Step 5: counts for the gauge.
    const counts = await withTx(
      this.db,
      scope,
      actor,
      async (tx) =>
        await tx.execute<{ status: CallStatus; n: number }>(
          sql`SELECT status, count(*)::int AS n FROM app.integration_calls
               WHERE tenant_id = ${scope.tenantId}::uuid GROUP BY status`,
        ),
      READ_ONLY,
    );
    for (const { status, n } of counts.rows) result.counts[status] = n;

    if (claimed.length > 0 || spent.length > 0) {
      this.logger.log(
        `integrations.call: claimed ${result.claimed}, succeeded ${result.succeeded}, retried ${result.retried}, dead ${result.dead}`,
      );
    }
    return result;
  }

  /**
   * Just before a call is sent: renews this runner's claim, so the lease covers the send and not the earlier calls of
   * the batch. Null when the row is no longer ours (another runner reclaimed it or marked it dead): it is not sent.
   */
  private async renewClaim(
    rowScope: TxScope,
    actor: Actor,
    row: ClaimedRow,
    claimedAt: Date,
  ): Promise<Date | null> {
    // Never earlier than the claim it renews: a clock that stepped back must not shorten the lease.
    const fresh = new Date(Math.max(this.clock().getTime(), claimedAt.getTime()));
    const renewed = await withTx(
      this.db,
      rowScope,
      actor,
      async (tx) =>
        await tx
          .update(integrationCalls)
          .set({ claimedAt: fresh })
          .where(
            and(
              scoped(rowScope).where(integrationCalls, eq(integrationCalls.id, row.id)),
              eq(integrationCalls.status, 'running'),
              eq(integrationCalls.attempts, row.attempts),
              eq(integrationCalls.claimedAt, claimedAt),
            ),
          )
          .returning({ id: integrationCalls.id }),
      UNAUDITED_WRITE,
    );
    return renewed.length === 0 ? null : fresh;
  }

  /** Step 2 for one call: load its connection, then run the adapter with no transaction open. */
  private async run(
    rowScope: TxScope,
    actor: Actor,
    row: ClaimedRow,
  ): Promise<{ outcome: Outcome; connection: ConnectionRow | undefined }> {
    const connection = await withTx(
      this.db,
      rowScope,
      actor,
      async (tx) =>
        (
          await tx
            .select()
            .from(integrationConnections)
            .where(
              scoped(rowScope).where(
                integrationConnections,
                eq(integrationConnections.id, row.connection_id),
              ),
            )
            .limit(1)
        )[0],
      READ_ONLY,
    );
    if (connection === undefined || connection.status === 'disabled') {
      return { outcome: { kind: 'dead', message: 'Connection is disabled.' }, connection };
    }
    const adapter = this.registry.get(connection.adapterKey);
    if (adapter === undefined) {
      return {
        outcome: { kind: 'dead', message: `No adapter ${connection.adapterKey} in this process.` },
        connection,
      };
    }
    const op = adapter.operations[row.operation];
    if (op === undefined) {
      return {
        outcome: {
          kind: 'dead',
          message: `Adapter ${connection.adapterKey} has no operation ${row.operation}.`,
        },
        connection,
      };
    }
    let ctx: AdapterContext;
    let input: unknown;
    try {
      ctx = adapterContext(
        adapter,
        connection,
        this.secrets,
        actor.correlationId,
        outboundFetch,
        row.id,
      );
      if (row.input_ciphertext === null) throw new Error('no stored input');
      input = op.input.parse(this.secrets.openInput(row.id, row.input_ciphertext));
    } catch {
      return {
        outcome: { kind: 'dead', message: 'The stored call does not fit this adapter.' },
        connection,
      };
    }

    // Credentials, and every string of 4+ characters in the sealed input, never reach the staff-readable error.
    const credentialStrings = secretStringsOf(ctx.credentials);
    const hidden = [...credentialStrings, ...secretStringsOf(input)];
    let answer: { output: unknown; externalRef?: string };
    try {
      answer = await op.run(ctx, input);
    } catch (e) {
      const message = redact(e instanceof Error ? e.message : String(e), hidden);
      const permanent = e instanceof AdapterPermanentError || e instanceof OutboundUrlRefusedError;
      return {
        outcome: {
          kind: permanent || row.attempts >= row.max_attempts ? 'dead' : 'retry',
          message,
        },
        connection,
      };
    }
    try {
      return {
        outcome: {
          kind: 'succeeded',
          output: op.output.parse(answer.output),
          externalRef:
            answer.externalRef === undefined
              ? null
              : redact(answer.externalRef, credentialStrings).slice(0, 200),
        },
        connection,
      };
    } catch (e) {
      const message = e instanceof ZodError ? 'The answer does not fit this operation.' : String(e);
      return {
        outcome: { kind: 'dead', message: redact(message, hidden) },
        connection,
      };
    }
  }

  /**
   * Step 3 for one call. Returns null when the claim guard matched nothing (another runner reclaimed the call), else
   * the connection's name and whether this call moved it to `error`.
   */
  private async finish(
    tx: DbTransaction,
    rowScope: TxScope,
    row: ClaimedRow,
    claimedAt: Date,
    now: Date,
    outcome: Outcome,
  ): Promise<{ name: string | null; wentToError: boolean } | null> {
    const guard = and(
      scoped(rowScope).where(integrationCalls, eq(integrationCalls.id, row.id)),
      eq(integrationCalls.status, 'running'),
      eq(integrationCalls.attempts, row.attempts),
      eq(integrationCalls.claimedAt, claimedAt),
    );
    const set: Partial<typeof integrationCalls.$inferInsert> =
      outcome.kind === 'succeeded'
        ? {
            status: 'succeeded',
            finishedAt: now,
            claimedAt: null,
            error: null,
            responseSummary: summarize(outcome.output),
            externalRef: outcome.externalRef,
          }
        : outcome.kind === 'retry'
          ? {
              status: 'queued',
              claimedAt: null,
              nextAttemptAt: new Date(now.getTime() + backoffMinutes(row.attempts) * 60_000),
              error: outcome.message,
            }
          : { status: 'dead', finishedAt: now, claimedAt: null, error: outcome.message };
    const [updated] = await tx
      .update(integrationCalls)
      .set(set)
      .where(guard)
      .returning({ id: integrationCalls.id });
    if (updated === undefined) return null;

    if (outcome.kind === 'succeeded') {
      // Audit ignores these columns (0308).
      await tx
        .update(integrationConnections)
        .set({ consecutiveFailures: 0, lastOkAt: now, lastError: null })
        .where(
          scoped(rowScope).where(
            integrationConnections,
            eq(integrationConnections.id, row.connection_id),
          ),
        );
      return { name: null, wentToError: false };
    }
    if (outcome.kind === 'retry') return { name: null, wentToError: false };
    return this.connectionFailed(tx, rowScope, row.connection_id, row.id, outcome.message);
  }

  /** One more dead call on a connection: the counter, and at the threshold the move to `error` and the notice. */
  private async connectionFailed(
    tx: DbTransaction,
    rowScope: TxScope,
    connectionId: string,
    callId: string,
    message: string,
  ): Promise<{ name: string | null; wentToError: boolean }> {
    const where = scoped(rowScope).where(
      integrationConnections,
      eq(integrationConnections.id, connectionId),
    );
    const [connection] = await tx
      .update(integrationConnections)
      .set({
        consecutiveFailures: sql`${integrationConnections.consecutiveFailures} + 1`,
        lastError: message,
      })
      .where(where)
      .returning({
        consecutiveFailures: integrationConnections.consecutiveFailures,
        status: integrationConnections.status,
        name: integrationConnections.name,
      });
    if (connection === undefined) return { name: null, wentToError: false };
    if (connection.consecutiveFailures < ERROR_AFTER_DEAD_CALLS || connection.status !== 'active') {
      return { name: connection.name, wentToError: false };
    }
    await tx.update(integrationConnections).set({ status: 'error' }).where(where);
    await this.notify.notifyRole(tx, 'founder', {
      title: 'Connection needs attention',
      body: `${connection.name}: ${ERROR_AFTER_DEAD_CALLS} calls in a row failed.`,
      link: `/settings/integrations/connections/${connectionId}`,
      dedupeKey: `integration.error:${connectionId}:${callId}`,
    });
    return { name: connection.name, wentToError: true };
  }
}
