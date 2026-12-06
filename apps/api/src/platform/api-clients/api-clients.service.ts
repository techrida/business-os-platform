// API clients (X-S08): create a ZITADEL service account and its row, revoke it, and find the client of a token.
// No transaction is open during a ZITADEL call (BC-backend §6e): create and revoke call it before or after theirs.
import {
  type ApiClientCreatedDto,
  type ApiClientDto,
  type CreateApiClientBody,
  PUBLIC_API_PERMISSIONS,
} from '@bos/contracts';
import { apiClients, idpOrgs, scoped, users } from '@bos/db';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';

import { AuditService } from '../audit/audit.service';
import {
  ApiClientDirectory,
  type MachineClient,
  type RequestLimitResult,
} from '../authz/api-client-directory';
import { AppConfig } from '../config/config';
import { DB, type Db, type DbTransaction } from '../db/db.module';
import { withIdempotency } from '../db/idempotency';
import { TenantRunner } from '../db/tenant-run';
import { type Actor, READ_ONLY, systemActor, type TxScope, withTx } from '../db/tx';
import { UsersStore } from '../users/users.store';
import { ZitadelAdminClient } from '../users/zitadel-admin.client';
import {
  API_CLIENTS_LOOKUP_ACTOR,
  API_CLIENTS_USE_ACTOR,
  LAST_USED_WRITE_INTERVAL_MS,
  MACHINE_USERNAME_PREFIX,
  PUBLIC_API_PERMISSION_KEYS,
} from './api-clients.constants';
import {
  alreadyCreated,
  apiClientNotFound,
  notActive,
  providerFailed,
  toApiClientDto,
  toMachineClient,
  unprocessable,
} from './api-clients.rules';
import { RequestLimiter } from './request-limiter';

@Injectable()
export class ApiClientsService extends ApiClientDirectory {
  private readonly logger = new Logger('ApiClientsService');
  /** When each client's last_used_at was last written, so a busy client writes it at most once a minute. */
  private readonly lastUseWrites = new Map<string, number>();

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly tenants: TenantRunner,
    private readonly users: UsersStore,
    private readonly zitadel: ZitadelAdminClient,
    private readonly audit: AuditService,
    private readonly limiter: RequestLimiter,
    private readonly config: AppConfig,
    @Optional()
    @Inject(PUBLIC_API_PERMISSION_KEYS)
    private readonly allowedKeys?: readonly string[],
  ) {
    super();
  }

  async list(scope: TxScope): Promise<ApiClientDto[]> {
    const rows = await this.tenants.runInTenant(
      scope,
      systemActor(API_CLIENTS_LOOKUP_ACTOR),
      async (tx) =>
        await tx
          .select()
          .from(apiClients)
          .where(scoped(scope).where(apiClients))
          .orderBy(desc(apiClients.createdAt), desc(apiClients.id)),
      READ_ONLY,
    );
    return rows.map(toApiClientDto);
  }

  /** Changed from the ledger's (tx, body, createdBy): ZITADEL is called before and after the transaction. */
  async create(
    scope: TxScope,
    actor: Actor,
    idempotencyKey: string,
    body: CreateApiClientBody,
  ): Promise<ApiClientCreatedDto> {
    const allowed: readonly string[] = this.allowedKeys ?? PUBLIC_API_PERMISSIONS.map((p) => p.key);
    if (body.permissionKeys.some((key) => !allowed.includes(key))) {
      throw unprocessable(
        'permissionKeys',
        'unknown_permission',
        'This permission cannot be given to an API client.',
      );
    }
    const permissionKeys = [...new Set(body.permissionKeys)].sort();
    if (body.expiresAt !== null && new Date(body.expiresAt) <= new Date()) {
      throw unprocessable('expiresAt', 'expires_in_past', 'Pick a time in the future.');
    }

    const [org] = await this.tenants.runInTenant(
      scope,
      actor,
      async (tx) =>
        await tx
          .select({ id: idpOrgs.id, zitadelOrgId: idpOrgs.zitadelOrgId })
          .from(idpOrgs)
          .where(and(eq(idpOrgs.tenantId, scope.tenantId), eq(idpOrgs.kind, 'staff')))
          .limit(1),
      READ_ONLY,
    );
    if (org === undefined) throw new Error('api-clients: the tenant has no staff IdP org');

    const id = randomUUID();
    const username = MACHINE_USERNAME_PREFIX + id;
    let zitadelUserId: string | undefined;
    let secret: string;
    try {
      zitadelUserId = await this.zitadel.createMachineUser(org.zitadelOrgId, username, body.name);
      secret = await this.zitadel.addSecret(zitadelUserId);
    } catch (error) {
      if (zitadelUserId !== undefined) {
        await this.zitadel.deleteUser(zitadelUserId).catch(() => undefined);
      }
      this.logger.warn(
        `api-clients.create: identity provider failed (${error instanceof Error ? error.name : 'error'})`,
      );
      throw providerFailed();
    }
    const machineUserId = zitadelUserId;

    let result;
    try {
      result = await withTx(this.db, scope, actor, (tx) =>
        withIdempotency(
          tx,
          { command: 'api_clients.create', key: idempotencyKey, body },
          async () => {
            const userId = await this.users.insertUser(tx, scope, {
              zitadelUserId: machineUserId,
              idpOrgId: org.id,
              email: null,
              displayName: body.name,
              status: 'active',
            });
            await this.users.hideUser(tx, userId, 'service_account');
            const [row] = await tx
              .insert(apiClients)
              .values({
                id,
                tenantId: scope.tenantId,
                organizationId: scope.organizationId,
                userId,
                name: body.name,
                permissionKeys,
                expiresAt: body.expiresAt === null ? null : new Date(body.expiresAt),
                createdBy: actor.id,
              })
              .returning();
            if (row === undefined) throw new Error('api-clients: insert returned no row');
            // Drops any cached "this user is no API client" answer at once.
            await this.users.bumpAuthzVersion(tx, scope);
            // Never the secret: neither here nor in the stored idempotent answer.
            await this.audit.record(tx, {
              action: 'api_clients.token_issued',
              entityType: 'api_client',
              entityId: id,
              after: { name: body.name, permissionKeys },
            });
            return { status: 201, response: { client: toApiClientDto(row), clientId: username } };
          },
        ),
      );
    } catch (error) {
      await this.zitadel.deleteUser(machineUserId).catch(() => undefined);
      throw error;
    }
    if (result.replayed) {
      // The first create's machine user holds the client; this one is not used.
      await this.zitadel.deleteUser(machineUserId).catch(() => undefined);
      throw alreadyCreated();
    }

    return {
      ...result.response,
      token: secret,
      tokenUrl: this.config.OIDC_ISSUER.replace(/\/+$/, '') + '/oauth/v2/token',
      scope: [
        'openid',
        'urn:zitadel:iam:org:project:id:' + this.config.OIDC_AUDIENCE + ':aud',
        'urn:zitadel:iam:user:resourceowner',
      ].join(' '),
    };
  }

  /** The database part of a revoke, inside the caller's transaction (opened with withTx). */
  async revoke(tx: DbTransaction, id: string, revokedBy: string): Promise<ApiClientDto> {
    const scope = await this.users.txScope(tx);
    const here = scoped(scope).where(apiClients, eq(apiClients.id, id));
    const [locked] = await tx.select().from(apiClients).where(here).for('update');
    if (locked === undefined) throw apiClientNotFound();
    if (locked.status !== 'active') throw notActive();
    const now = new Date();
    const [updated] = await tx
      .update(apiClients)
      .set({
        status: 'revoked',
        revokedBy,
        revokedAt: now,
        updatedAt: now,
        version: sql`${apiClients.version} + 1`,
      })
      .where(here)
      .returning();
    if (updated === undefined) throw apiClientNotFound();
    // Every API instance refuses the client on its next request: the interceptor keys its cache to this version.
    await this.users.bumpAuthzVersion(tx, scope);
    await this.audit.record(tx, {
      action: 'api_clients.revoke',
      entityType: 'api_client',
      entityId: id,
      before: { status: 'active' },
      after: { status: 'revoked' },
    });
    return toApiClientDto(updated);
  }

  /** The route's command: withTx + withIdempotency around revoke, then ZITADEL deactivation after commit. */
  async revokeCommand(
    scope: TxScope,
    actor: Actor,
    idempotencyKey: string,
    id: string,
  ): Promise<ApiClientDto> {
    const out = await withTx(this.db, scope, actor, (tx) =>
      withIdempotency(
        tx,
        { command: 'api_clients.revoke', key: idempotencyKey, body: { id } },
        async () => ({
          status: 200,
          response: await this.revoke(tx, id, actor.id),
        }),
      ),
    );
    const zitadelUserId = await this.zitadelUserIdOf(scope, id);
    if (zitadelUserId !== null) {
      try {
        await this.zitadel.deactivateUser(zitadelUserId);
      } catch {
        this.logger.warn(
          'api-clients.revoke: deactivating the machine user failed; the API already refuses it',
        );
      }
    }
    return out.response;
  }

  async findByZitadelUserId(scope: TxScope, zitadelUserId: string): Promise<MachineClient | null> {
    // Any company of the tenant: the client acts in its own organizationId.
    const [row] = await this.tenants.runInTenant(
      scope,
      systemActor(API_CLIENTS_LOOKUP_ACTOR),
      async (tx) =>
        await tx
          .select({ c: apiClients })
          .from(apiClients)
          .innerJoin(
            users,
            and(eq(users.tenantId, apiClients.tenantId), eq(users.id, apiClients.userId)),
          )
          .where(
            and(eq(apiClients.tenantId, scope.tenantId), eq(users.zitadelUserId, zitadelUserId)),
          )
          .limit(1),
      READ_ONLY,
    );
    return row === undefined ? null : toMachineClient(row.c);
  }

  hit(tenantId: string, client: MachineClient): Promise<RequestLimitResult> {
    return this.limiter.hit(tenantId, client.id, client.requestsPerMinute, client.requestsPerDay);
  }

  recordUse(scope: TxScope, apiClientId: string): void {
    const now = Date.now();
    const last = this.lastUseWrites.get(apiClientId);
    if (last !== undefined && now - last < LAST_USED_WRITE_INTERVAL_MS) return;
    this.lastUseWrites.set(apiClientId, now);
    // Default options: the audit trigger ignores last_used_at (0310).
    void this.tenants
      .runInTenant(
        scope,
        systemActor(API_CLIENTS_USE_ACTOR),
        async (tx) =>
          await tx
            .update(apiClients)
            .set({ lastUsedAt: new Date() })
            .where(and(eq(apiClients.tenantId, scope.tenantId), eq(apiClients.id, apiClientId))),
      )
      .catch(() => this.logger.warn('api-clients: could not record last use'));
  }

  /** The machine's ZITADEL user id, read after the revoke committed. */
  private async zitadelUserIdOf(scope: TxScope, id: string): Promise<string | null> {
    const [row] = await this.tenants.runInTenant(
      scope,
      systemActor(API_CLIENTS_LOOKUP_ACTOR),
      async (tx) =>
        await tx
          .select({ zitadelUserId: users.zitadelUserId })
          .from(apiClients)
          .innerJoin(
            users,
            and(eq(users.tenantId, apiClients.tenantId), eq(users.id, apiClients.userId)),
          )
          .where(and(eq(apiClients.tenantId, scope.tenantId), eq(apiClients.id, id)))
          .limit(1),
      READ_ONLY,
    );
    return row?.zitadelUserId ?? null;
  }
}
