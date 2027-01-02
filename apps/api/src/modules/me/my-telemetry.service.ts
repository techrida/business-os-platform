// Per-user telemetry opt-in preference. The database row is authoritative; after each committed
// read/write the session directory refreshes the short-lived Valkey consent key and the cross-session
// opt-in override, so active sessions and sibling tabs see opt-out immediately without business DB reads.
import { TelemetryPreferenceSchema } from '@bos/contracts';
import { users } from '@bos/db';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { READ_ONLY, requestTx, withTx } from '../../platform/db/tx';
import { SessionDirectory } from './session-directory';

const REVISION_SQL = sql<string>`floor(extract(epoch from clock_timestamp()) * 1000000)::bigint::text`;

@Injectable()
export class MyTelemetryService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly directory: SessionDirectory,
  ) {}

  async get(): Promise<{ optIn: boolean }> {
    const p = principal();
    const { scope, actor } = requestTx();
    const rows = await withTx(
      this.db,
      scope,
      actor,
      (tx) =>
        tx
          .select({ telemetryOptIn: users.telemetryOptIn })
          .from(users)
          .where(and(eq(users.tenantId, scope.tenantId), eq(users.id, p.userId)))
          .limit(1),
      READ_ONLY,
    );
    const row = rows[0];
    if (row === undefined) {
      throw new NotFoundException({ code: 'not_found', message: 'User not found' });
    }
    const optIn = row.telemetryOptIn;
    // Read-side refresh: never touches the override, and refuses to issue consent when a newer
    // preference change is already reflected there.
    await this.refreshConsent(scope.tenantId, p.userId, optIn);
    return { optIn };
  }

  async update(body: unknown): Promise<{ optIn: boolean }> {
    const parsed = TelemetryPreferenceSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Invalid telemetry preference');
    const p = principal();
    const { scope, actor } = requestTx();
    const optIn = parsed.data.optIn;

    const revision = await withTx(this.db, scope, actor, async (tx) => {
      const rows = await tx
        .select({ telemetryOptIn: users.telemetryOptIn, revision: REVISION_SQL })
        .from(users)
        .where(and(eq(users.tenantId, scope.tenantId), eq(users.id, p.userId)))
        .limit(1);
      const row = rows[0];
      if (row === undefined) {
        throw new NotFoundException({ code: 'not_found', message: 'User not found' });
      }
      if (row.telemetryOptIn === optIn) {
        if (typeof row.revision !== 'string' || row.revision.length === 0) {
          throw new NotFoundException({ code: 'not_found', message: 'User not found' });
        }
        return row.revision;
      }
      const updated = await tx
        .update(users)
        .set({ telemetryOptIn: optIn, updatedAt: new Date() })
        .where(and(eq(users.tenantId, scope.tenantId), eq(users.id, p.userId)))
        .returning({ id: users.id, revision: REVISION_SQL });
      const changed = updated[0];
      if (
        updated.length !== 1 ||
        changed === undefined ||
        typeof changed.revision !== 'string' ||
        changed.revision.length === 0
      ) {
        throw new NotFoundException({ code: 'not_found', message: 'User not found' });
      }
      await this.audit.record(tx, {
        action: 'users.telemetry_preference_changed',
        entityType: 'users',
        entityId: p.userId,
        before: { optIn: row.telemetryOptIn },
        after: { optIn },
        meta: { organizationId: scope.organizationId },
      });
      return changed.revision;
    });

    // Runs only after the transaction committed (including idempotent retries, so a retry repairs
    // any stale override left by an earlier post-commit propagation failure).
    let applied: boolean;
    try {
      applied = await this.directory.setDiagnosticPreference({
        tenantId: scope.tenantId,
        userId: p.userId,
        optIn,
        revision,
      });
    } catch {
      throw new ServiceUnavailableException(
        'Your telemetry preference was saved but could not be propagated to active sessions. Try again.',
      );
    }
    if (!applied) {
      throw new ConflictException(
        'Your telemetry preference was updated by a newer request. Reload and try again.',
      );
    }
    return { optIn };
  }

  private async refreshConsent(
    tenantId: string,
    userId: string,
    optIn: boolean,
  ): Promise<void> {
    try {
      await this.directory.refreshDiagnosticConsent({ tenantId, userId, optIn });
    } catch {
      throw new ServiceUnavailableException(
        'Your telemetry preference could not be checked. Try again.',
      );
    }
  }
}
