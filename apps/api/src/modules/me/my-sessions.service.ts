import {
  RecordSignInBodySchema,
  SessionRefSchema,
  type RevokeOthersResult,
  type SessionDto,
  type SignInDto,
} from '@bos/contracts';
import { userSignIns } from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { and, desc, eq, inArray } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, requestTx, UNAUDITED_WRITE, withTx } from '../../platform/db/tx';
import { describeUserAgent } from './user-agent';
import { SIGN_IN_LIST_LIMIT } from './my-sessions.constants';
import { SessionDirectory } from './session-directory';

@Injectable()
export class MySessionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly directory: SessionDirectory,
    private readonly audit: AuditService,
  ) {}

  async list(currentRef: string | undefined): Promise<SessionDto[]> {
    const p = principal();
    const current = this.validRef(currentRef);
    const live = await this.directoryCall(() => this.directory.liveSessions(p.zitadelUserId));
    if (live.length === 0) return [];

    const { scope, actor } = requestTx();
    const rows = await withTx(
      this.db,
      scope,
      actor,
      (tx) =>
        tx
          .select({
            sessionRef: userSignIns.sessionRef,
            at: userSignIns.at,
            ip: userSignIns.ip,
            userAgent: userSignIns.userAgent,
          })
          .from(userSignIns)
          .where(
            and(
              eq(userSignIns.tenantId, p.tenantId),
              eq(userSignIns.userId, p.userId),
              inArray(
                userSignIns.sessionRef,
                live.map((session) => session.ref),
              ),
            ),
          )
          .orderBy(desc(userSignIns.at)),
      READ_ONLY,
    );

    const details = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      if (!details.has(row.sessionRef)) details.set(row.sessionRef, row);
    }

    return live
      .map((session, index) => {
        const row = details.get(session.ref);
        const { browser, system } = describeUserAgent(row?.userAgent ?? null);
        return {
          index,
          dto: {
            ref: session.ref,
            app: session.app,
            browser,
            system,
            ip: row?.ip ?? null,
            startedAt: row ? row.at.toISOString() : null,
            lastSeenAt: null,
            current: session.ref === current,
          },
        };
      })
      .sort((a, b) => {
        if (a.dto.current !== b.dto.current) return a.dto.current ? -1 : 1;
        if (a.dto.startedAt === null && b.dto.startedAt !== null) return 1;
        if (a.dto.startedAt !== null && b.dto.startedAt === null) return -1;
        if (a.dto.startedAt !== null && b.dto.startedAt !== null) {
          const started = Date.parse(b.dto.startedAt) - Date.parse(a.dto.startedAt);
          if (started !== 0) return started;
        }
        return a.index - b.index;
      })
      .map(({ dto }) => dto);
  }

  async revoke(ref: string, currentRef: string | undefined): Promise<void> {
    const p = principal();
    const targetRef = this.validRef(ref);
    if (targetRef === null)
      throw new NotFoundException({ code: 'not_found', message: 'Session not found' });
    if (targetRef === this.validRef(currentRef)) {
      throw new ConflictException({
        code: 'cannot_revoke_current_session',
        message: 'You cannot end the session you are using. Sign out instead.',
      });
    }

    const live = await this.directoryCall(() => this.directory.liveSessions(p.zitadelUserId));
    const target = live.find((session) => session.ref === targetRef);
    if (target === undefined)
      throw new NotFoundException({ code: 'not_found', message: 'Session not found' });

    const seconds = await this.directoryCall(() => this.directory.secondsLeft(target));
    if (seconds === 0)
      throw new NotFoundException({ code: 'not_found', message: 'Session not found' });
    await this.directoryCall(() => this.directory.revoke(p.zitadelUserId, target, seconds));

    const { scope, actor } = requestTx();
    await withTx(this.db, scope, actor, (tx) =>
      this.audit.record(tx, {
        action: 'session.revoked',
        entityType: 'users',
        entityId: p.userId,
        meta: { app: target.app },
      }),
    );
  }

  async revokeOthers(currentRef: string | undefined): Promise<RevokeOthersResult> {
    const p = principal();
    const current = this.validRef(currentRef);
    if (current === null) {
      throw new BadRequestException({
        code: 'bad_request',
        message: 'The current session is not known.',
      });
    }

    const live = await this.directoryCall(() => this.directory.liveSessions(p.zitadelUserId));
    let revoked = 0;
    for (const session of live) {
      if (session.ref === current) continue;
      const seconds = await this.directoryCall(() => this.directory.secondsLeft(session));
      if (seconds > 0) {
        await this.directoryCall(() => this.directory.revoke(p.zitadelUserId, session, seconds));
        revoked += 1;
      }
    }

    const { scope, actor } = requestTx();
    await withTx(this.db, scope, actor, (tx) =>
      this.audit.record(tx, {
        action: 'session.others_revoked',
        entityType: 'users',
        entityId: p.userId,
        meta: { revoked },
      }),
    );
    return { revoked };
  }

  async signIns(): Promise<SignInDto[]> {
    const p = principal();
    const { scope, actor } = requestTx();
    const rows = await withTx(
      this.db,
      scope,
      actor,
      (tx) =>
        tx
          .select({
            at: userSignIns.at,
            app: userSignIns.app,
            ip: userSignIns.ip,
            userAgent: userSignIns.userAgent,
          })
          .from(userSignIns)
          .where(and(eq(userSignIns.tenantId, p.tenantId), eq(userSignIns.userId, p.userId)))
          .orderBy(desc(userSignIns.at))
          .limit(SIGN_IN_LIST_LIMIT),
      READ_ONLY,
    );
    return rows.map((row) => ({
      at: row.at.toISOString(),
      app: row.app,
      ...describeUserAgent(row.userAgent),
      ip: row.ip,
    }));
  }

  async recordSignIn(body: unknown): Promise<void> {
    const parsed = RecordSignInBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'bad_request',
        message: parsed.error.issues[0]?.message ?? 'The sign-in could not be read',
      });
    }

    const p = principal();
    const { scope, actor } = requestTx();
    await withTx(
      this.db,
      scope,
      actor,
      (tx) =>
        tx.insert(userSignIns).values({
          tenantId: p.tenantId,
          userId: p.userId,
          app: parsed.data.app,
          ip: parsed.data.ip,
          userAgent: parsed.data.userAgent,
          sessionRef: parsed.data.sessionRef,
        }),
      UNAUDITED_WRITE,
    );
  }

  private async directoryCall<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch {
      throw new ServiceUnavailableException(
        'Your sessions could not be read or changed. Try again.',
      );
    }
  }

  private validRef(value: string | undefined): string | null {
    const parsed = SessionRefSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
  }
}
