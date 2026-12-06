// The adapter frame (unit X-S06): connections with sealed credentials, calls queued in the caller's transaction,
// "test connection", the call log, retry of a dead call, and signed inbound messages. No network call ever runs
// inside a transaction: an adapter's test and an inbound verify run between a read and a write transaction.
import { randomUUID } from 'node:crypto';

import type {
  ConnectionTestResultDto,
  CreateConnectionBody,
  IntegrationAdapterInfoDto,
  IntegrationCallDto,
  IntegrationConnectionDto,
  ListIntegrationCallsQuery,
  UpdateConnectionBody,
} from '@bos/contracts';
import { integrationCalls, integrationConnections, scoped } from '@bos/db';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { and, asc, desc, eq } from 'drizzle-orm';

import { AuditService } from '../audit/audit.service';
import { pgErrorCode } from '../db/busy';
import { DB, type Db, type DbTransaction } from '../db/db.module';
import { withIdempotency, updateVersioned } from '../db/idempotency';
import { TenantRunner } from '../db/tenant-run';
import { type Actor, READ_ONLY, systemActor, type TxScope, withTx } from '../db/tx';
import type { AdapterContext, InboundRequest, IntegrationAdapter } from './adapter';
import { AdapterRegistry } from './adapter-registry';
import { IntegrationSecrets } from './integration-secrets';
import {
  INTEGRATIONS_INBOUND_ACTOR,
  INTEGRATIONS_READ_ACTOR,
  MAX_ATTEMPTS,
} from './integrations.constants';
import {
  adapterContext,
  callNotDead,
  callNotFound,
  conflict,
  type ConnectionRow,
  connectionNotFound,
  redact,
  secretStringsOf,
  summarize,
  toCallDto,
  toConnectionDto,
  txScopeOf,
  unprocessable,
} from './integrations.rules';
import { outboundFetch } from './outbound-fetch';

const NAME_UNIQUE = 'integration_connections_tenant_org_adapter_name_unique';
const CALL_KEY_TARGET = [
  integrationCalls.tenantId,
  integrationCalls.connectionId,
  integrationCalls.direction,
  integrationCalls.idempotencyKey,
];

/** The constraint name of a pg error, also when drizzle wraps it (`cause`). */
function pgConstraintOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5; depth += 1) {
    if (typeof current !== 'object' || current === null) return undefined;
    const { constraint, cause } = current as { constraint?: unknown; cause?: unknown };
    if (typeof constraint === 'string') return constraint;
    current = cause;
  }
  return undefined;
}

/** Runs a write that may hit the name key, and answers 409 for it. */
async function nameChecked<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (pgErrorCode(error) === '23505' && pgConstraintOf(error) === NAME_UNIQUE) {
      throw conflict('A connection with this name already exists for this adapter.');
    }
    throw error;
  }
}

const inboundNotFound = () => new NotFoundException({ code: 'not_found', message: 'Not found' });

/** The where clause of one connection in the caller's entity. */
const connectionIn = (scope: TxScope, id: string) =>
  scoped(scope).where(integrationConnections, eq(integrationConnections.id, id));

@Injectable()
export class IntegrationsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly tenants: TenantRunner,
    private readonly registry: AdapterRegistry,
    private readonly secrets: IntegrationSecrets,
    private readonly audit: AuditService,
  ) {}

  registerAdapter(adapter: IntegrationAdapter): void {
    this.registry.register(adapter);
  }

  async call(
    tx: DbTransaction,
    connectionId: string,
    operation: string,
    input: unknown,
    options: { idempotencyKey: string },
  ): Promise<{ callId: string; created: boolean }> {
    const scope = await txScopeOf(tx);
    const key = options.idempotencyKey.trim();
    if (key.length < 1 || key.length > 200) {
      throw new Error('idempotencyKey must be 1 to 200 characters');
    }
    const [row] = await tx
      .select()
      .from(integrationConnections)
      .where(connectionIn(scope, connectionId))
      .limit(1);
    if (row === undefined) throw connectionNotFound();
    if (row.status === 'disabled') throw conflict('This connection is disabled.');
    if (row.status === 'draft') throw conflict('This connection has not passed a test yet.');
    const adapter = this.registry.get(row.adapterKey);
    if (adapter === undefined) throw new Error(`No adapter ${row.adapterKey} is registered`);
    const op = adapter.operations[operation];
    if (op === undefined)
      throw new Error(`Adapter ${row.adapterKey} has no operation ${operation}`);
    // A ZodError reaches the caller: a bad input is the calling lane's bug.
    const parsed = op.input.parse(input);
    const callId = randomUUID();
    const inserted = await tx
      .insert(integrationCalls)
      .values({
        id: callId,
        tenantId: row.tenantId,
        organizationId: row.organizationId,
        connectionId,
        direction: 'out',
        operation,
        idempotencyKey: key,
        status: 'queued',
        maxAttempts: op.maxAttempts ?? MAX_ATTEMPTS,
        inputCiphertext: this.secrets.sealInput(callId, parsed),
        requestSummary: summarize(parsed),
      })
      .onConflictDoNothing({ target: CALL_KEY_TARGET })
      .returning({ id: integrationCalls.id });
    if (inserted.length > 0) return { callId, created: true };
    // The first call's input is kept; this one is ignored.
    const [existing] = await tx
      .select({ id: integrationCalls.id })
      .from(integrationCalls)
      .where(
        and(
          eq(integrationCalls.tenantId, scope.tenantId),
          eq(integrationCalls.connectionId, connectionId),
          eq(integrationCalls.direction, 'out'),
          eq(integrationCalls.idempotencyKey, key),
        ),
      )
      .limit(1);
    if (existing === undefined) throw new Error('integration call vanished after a key conflict');
    return { callId: existing.id, created: false };
  }

  listAdapters(): IntegrationAdapterInfoDto[] {
    return this.registry.list().map((a) => ({
      key: a.key,
      operations: Object.keys(a.operations).sort(),
      hasInbound: a.inbound !== undefined,
      hasCredentials: a.credentialSchema !== null,
    }));
  }

  listConnections(scope: TxScope): Promise<IntegrationConnectionDto[]> {
    return this.tenants.runInTenant(
      scope,
      systemActor(INTEGRATIONS_READ_ACTOR),
      async (tx) =>
        (
          await tx
            .select()
            .from(integrationConnections)
            .where(scoped(scope).where(integrationConnections))
            .orderBy(asc(integrationConnections.name), asc(integrationConnections.id))
        ).map(toConnectionDto),
      READ_ONLY,
    );
  }

  async createConnection(
    tx: DbTransaction,
    body: CreateConnectionBody,
    createdBy: string,
  ): Promise<IntegrationConnectionDto> {
    const scope = await txScopeOf(tx);
    const adapter = this.adapterFor(body.adapterKey);
    const config = this.parseConfig(adapter, body.config);
    const id = randomUUID();
    const credentials =
      body.credentials === undefined ? undefined : this.parseCredentials(adapter, body.credentials);
    const [row] = await nameChecked(() =>
      tx
        .insert(integrationConnections)
        .values({
          id,
          tenantId: scope.tenantId,
          organizationId: scope.organizationId,
          adapterKey: adapter.key,
          name: body.name,
          config,
          credentialsCiphertext:
            credentials === undefined ? null : this.secrets.sealCredentials(id, credentials),
          createdBy,
        })
        .returning(),
    );
    return toConnectionDto(row!);
  }

  async updateConnection(
    tx: DbTransaction,
    id: string,
    body: UpdateConnectionBody,
  ): Promise<IntegrationConnectionDto> {
    const scope = await txScopeOf(tx);
    const row = await this.lockConnection(tx, scope, id);
    if (row.status === 'disabled') throw conflict('This connection is disabled.');
    const set: Partial<typeof integrationConnections.$inferInsert> = { updatedAt: new Date() };
    if (body.name !== undefined) set.name = body.name;
    if (body.config !== undefined || body.credentials !== undefined) {
      const adapter = this.adapterFor(row.adapterKey);
      if (body.config !== undefined) set.config = this.parseConfig(adapter, body.config);
      if (body.credentials !== undefined) {
        set.credentialsCiphertext = this.secrets.sealCredentials(
          id,
          this.parseCredentials(adapter, body.credentials),
        );
      }
    }
    if (body.status === 'disabled') set.status = 'disabled';
    const updated = await nameChecked(() =>
      updateVersioned(tx, integrationConnections, id, body.version, set),
    );
    return toConnectionDto(updated);
  }

  async testConnection(scope: TxScope, actor: Actor, id: string): Promise<ConnectionTestResultDto> {
    const row = await this.tenants.runInTenant(
      scope,
      systemActor(INTEGRATIONS_READ_ACTOR),
      async (tx) => await this.readConnection(tx, scope, id),
      READ_ONLY,
    );
    if (row === undefined) throw connectionNotFound();
    if (row.status === 'disabled') throw conflict('This connection is disabled.');
    const adapter = this.registry.get(row.adapterKey);
    if (adapter === undefined) throw conflict("This connection's adapter is not available.");

    let ok = false;
    let error: string | null;
    let ctx: AdapterContext | undefined;
    try {
      ctx = adapterContext(
        adapter,
        row,
        this.secrets,
        actor.correlationId,
        outboundFetch,
        randomUUID(),
      );
    } catch {
      ctx = undefined;
    }
    if (ctx === undefined) {
      error = 'The stored settings do not fit this adapter.';
    } else {
      // Between transactions: the test is a network call.
      try {
        await adapter.test(ctx);
        ok = true;
        error = null;
      } catch (e) {
        error = redact(
          e instanceof Error ? e.message : String(e),
          secretStringsOf(ctx.credentials),
        ).slice(0, 500);
      }
    }

    let stale = false;
    const status = await withTx(this.db, scope, actor, async (tx) => {
      const current = await this.lockConnection(tx, scope, id);
      // Edited (or disabled) while the test ran: the result is for settings that are gone, so it changes nothing.
      if (current.version !== row.version) {
        stale = true;
        return current.status;
      }
      if (current.status === 'disabled') return current.status;
      const set: Partial<typeof integrationConnections.$inferInsert> = ok
        ? {
            status:
              current.status === 'draft' || current.status === 'error' ? 'active' : current.status,
            lastOkAt: new Date(),
            lastError: null,
            consecutiveFailures: 0,
          }
        : { lastError: error };
      const [updated] = await tx
        .update(integrationConnections)
        .set(set)
        .where(connectionIn(scope, id))
        .returning({ status: integrationConnections.status });
      const next = updated!.status;
      await this.audit.record(tx, {
        action: 'integrations.connection.test',
        entityType: 'integration_connection',
        entityId: id,
        after: { ok, status: next },
      });
      return next;
    });
    if (stale) {
      return { ok: false, error: 'The settings changed during the test. Test again.', status };
    }
    return { ok, error, status };
  }

  listCalls(
    scope: TxScope,
    connectionId: string,
    query: ListIntegrationCallsQuery,
  ): Promise<{ items: IntegrationCallDto[]; total: number }> {
    return this.tenants.runInTenant(
      scope,
      systemActor(INTEGRATIONS_READ_ACTOR),
      async (tx) => {
        if ((await this.readConnection(tx, scope, connectionId)) === undefined) {
          throw connectionNotFound();
        }
        const where = scoped(scope).where(
          integrationCalls,
          and(
            eq(integrationCalls.connectionId, connectionId),
            query.status ? eq(integrationCalls.status, query.status) : undefined,
            query.direction ? eq(integrationCalls.direction, query.direction) : undefined,
          ),
        );
        const rows = await tx
          .select()
          .from(integrationCalls)
          .where(where)
          .orderBy(desc(integrationCalls.createdAt), desc(integrationCalls.id))
          .limit(query.limit)
          .offset(query.offset);
        const total = await tx.$count(integrationCalls, where);
        return { items: rows.map(toCallDto), total };
      },
      READ_ONLY,
    );
  }

  async retryCall(tx: DbTransaction, callId: string): Promise<IntegrationCallDto> {
    const scope = await txScopeOf(tx);
    const [call] = await tx
      .select()
      .from(integrationCalls)
      .where(scoped(scope).where(integrationCalls, eq(integrationCalls.id, callId)))
      .for('update');
    if (call === undefined) throw callNotFound();
    if (call.status !== 'dead') throw callNotDead();
    const connection = await this.readConnection(tx, scope, call.connectionId);
    if (connection?.status === 'disabled') throw conflict('This connection is disabled.');
    const [updated] = await tx
      .update(integrationCalls)
      .set({
        status: 'queued',
        attempts: 0,
        nextAttemptAt: new Date(),
        claimedAt: null,
        error: null,
        finishedAt: null,
      })
      .where(scoped(scope).where(integrationCalls, eq(integrationCalls.id, callId)))
      .returning();
    await this.audit.record(tx, {
      action: 'integrations.call.retry',
      entityType: 'integration_call',
      entityId: callId,
      before: { status: 'dead', attempts: call.attempts },
      after: { status: 'queued' },
    });
    return toCallDto(updated!);
  }

  command<T>(
    scope: TxScope,
    actor: Actor,
    command: string,
    key: string,
    body: unknown,
    status: number,
    work: (tx: DbTransaction) => Promise<T>,
  ): Promise<T> {
    return withTx(this.db, scope, actor, async (tx) => {
      const done = await withIdempotency(
        tx,
        { command, key, body: { body, organizationId: scope.organizationId } },
        async () => ({ status, response: await work(tx) }),
      );
      return done.response;
    });
  }

  async receiveInbound(
    owner: TxScope,
    adapter: IntegrationAdapter,
    connectionId: string,
    request: InboundRequest,
  ): Promise<void> {
    const inboundActor = systemActor(INTEGRATIONS_INBOUND_ACTOR);
    const row = await this.tenants.runInTenant(
      owner,
      inboundActor,
      async (tx) =>
        (
          await tx
            .select()
            .from(integrationConnections)
            .where(
              scoped(owner).where(
                integrationConnections,
                and(
                  eq(integrationConnections.id, connectionId),
                  eq(integrationConnections.adapterKey, adapter.key),
                ),
              ),
            )
            .limit(1)
        )[0],
      READ_ONLY,
    );
    if (row === undefined || (row.status !== 'active' && row.status !== 'error')) {
      throw inboundNotFound();
    }
    if (adapter.credentialSchema !== null && row.credentialsCiphertext === null) {
      throw new UnauthorizedException('Invalid signature');
    }
    const inbound = adapter.inbound;
    if (inbound === undefined) throw inboundNotFound();
    const callId = randomUUID();
    const ctx: AdapterContext = {
      ...adapterContext(
        adapter,
        row,
        this.secrets,
        inboundActor.correlationId,
        outboundFetch,
        callId,
      ),
      fetch: () => Promise.reject(new Error('No network call inside an inbound handler')),
    };
    // Outside any transaction: verify may be slow or call out.
    const message = await inbound.verify(request, ctx.credentials);
    if (message === null) throw new UnauthorizedException('Invalid signature');
    if (typeof message.id !== 'string' || message.id.length < 1 || message.id.length > 200) {
      throw new BadRequestException('Message id is missing');
    }
    const rowScope = { tenantId: row.tenantId, organizationId: row.organizationId };
    await withTx(this.db, rowScope, inboundActor, async (tx) => {
      // Disabled or edited (credentials rotated) while verify ran: the check above is void.
      const current = await this.lockConnection(tx, rowScope, connectionId);
      if (current.status !== 'active' && current.status !== 'error') throw inboundNotFound();
      if (current.version !== row.version) {
        throw conflict('The connection changed while this message was checked. Send it again.');
      }
      const inserted = await tx
        .insert(integrationCalls)
        .values({
          id: callId,
          tenantId: row.tenantId,
          organizationId: row.organizationId,
          connectionId,
          direction: 'in',
          operation: 'inbound',
          idempotencyKey: message.id,
          status: 'succeeded',
          attempts: 1,
          maxAttempts: 1,
          requestSummary: summarize(message.body),
          finishedAt: new Date(),
        })
        .onConflictDoNothing({ target: CALL_KEY_TARGET })
        .returning({ id: integrationCalls.id });
      if (inserted.length === 0) throw conflict('This message was already received.');
      // A throw from the handler rolls the call row back too, so the provider's retry is accepted.
      await inbound.handle(ctx, message, tx);
    });
  }

  private async readConnection(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<ConnectionRow | undefined> {
    const [row] = await tx
      .select()
      .from(integrationConnections)
      .where(connectionIn(scope, id))
      .limit(1);
    return row;
  }

  private async lockConnection(
    tx: DbTransaction,
    scope: TxScope,
    id: string,
  ): Promise<ConnectionRow> {
    const [row] = await tx
      .select()
      .from(integrationConnections)
      .where(connectionIn(scope, id))
      .for('update');
    if (row === undefined) throw connectionNotFound();
    return row;
  }

  private adapterFor(key: string): IntegrationAdapter {
    const adapter = this.registry.get(key);
    if (adapter === undefined) {
      throw unprocessable('adapterKey', 'unknown_adapter', 'There is no adapter with this key.');
    }
    return adapter;
  }

  private parseConfig(adapter: IntegrationAdapter, config: unknown): Record<string, unknown> {
    const parsed = adapter.configSchema.safeParse(config);
    if (!parsed.success) {
      throw unprocessable('config', 'invalid_config', 'The settings do not fit this adapter.');
    }
    return parsed.data as Record<string, unknown>;
  }

  /** Never puts the credentials or the zod issue text in the answer. */
  private parseCredentials(adapter: IntegrationAdapter, credentials: unknown): unknown {
    if (adapter.credentialSchema === null) {
      throw unprocessable('credentials', 'no_credentials', 'This adapter takes no credentials.');
    }
    const parsed = adapter.credentialSchema.safeParse(credentials);
    if (!parsed.success) {
      throw unprocessable(
        'credentials',
        'invalid_credentials',
        'The credentials do not fit this adapter.',
      );
    }
    return parsed.data;
  }
}
