// The caller's own profile (PROD-U34): `GET /v1/me/profile` and `PUT /v1/me/profile/name`. Staff only: the portal
// has no profile dialog, and pictures are staff-only (images.service.ts).
//
// ZITADEL is the source of truth for names: the user mirror copies its name over app.users.display_name on every
// sync. So a name edit is written to ZITADEL first, with no transaction open (no-io-in-tx.test.ts), and then here
// under the user's row lock (the FOR NO KEY UPDATE lock a sync takes), audited `users.name_changed` as the caller.
// If the write here fails after ZITADEL took the name, ZITADEL is not undone and the person gets the new name: an
// "audit missing" line is logged, the next sync copies the name over, and that change carries no
// `users.name_changed` row. Saves for one person run one at a time under the lease their
// sign-in method changes use (sign-in-method-changes.ts), so two saves at once end equal in ZITADEL and here.
//
// `users.self_profile_edit` (on by default) has one value per tenant, on its default entity (tenant-wide-settings.ts).
import { randomUUID } from 'node:crypto';

import { type MyProfile, MY_PROFILE_ERROR_CODES, UpdateMyNameSchema } from '@bos/contracts';
import { users } from '@bos/db';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';

import { AuditService } from '../../platform/audit/audit.service';
import { type Principal, principal } from '../../platform/authz/principal';
import { DB, type Db } from '../../platform/db/db.module';
import { requestTx, withTx } from '../../platform/db/tx';
import { readSettingAt } from '../../platform/settings/tenant-wide-settings';
import { ctx } from '../../platform/tenancy/request-context';
import { UsersStore } from '../../platform/users/users.store';
import { type HumanName, ZitadelAdminClient } from '../../platform/users/zitadel-admin.client';
import { ImagesService } from '../images/images.service';
import { busy, SignInMethodChanges } from './sign-in-method-changes';

const SELF_PROFILE_EDIT = 'users.self_profile_edit';

/**
 * The shown name split into first word and the rest, for when ZITADEL cannot say: "Rich Van Moneyworth" is
 * given "Rich", family "Van Moneyworth".
 */
export function splitDisplayName(displayName: string | null): {
  givenName: string;
  familyName: string;
} {
  const [givenName = '', ...rest] = (displayName ?? '').trim().split(/\s+/);
  return { givenName, familyName: rest.join(' ') };
}

function assertStaff(p: Principal): void {
  if (p.orgKind !== 'staff') {
    throw new ForbiddenException({
      code: 'forbidden',
      message: 'Forbidden',
      reason: 'no_permission',
    });
  }
}

@Injectable()
export class MyProfileService {
  private readonly logger = new Logger(MyProfileService.name);
  private readonly lease: SignInMethodChanges;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly zitadel: ZitadelAdminClient,
    private readonly audit: AuditService,
    private readonly images: ImagesService,
    private readonly store: UsersStore,
  ) {
    this.lease = new SignInMethodChanges(db);
  }

  async get(): Promise<MyProfile> {
    const p = principal();
    assertStaff(p);
    const name = await this.zitadelName(ctx().userId);
    return await this.assemble(p, name);
  }

  async updateName(body: unknown): Promise<MyProfile> {
    const p = principal();
    assertStaff(p);
    const parsed = UpdateMyNameSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'bad_request',
        message: parsed.error.issues[0]?.message ?? 'Enter a first and a last name',
      });
    }
    const { scope } = requestTx();
    if (!(await readSettingAt(this.db, scope, SELF_PROFILE_EDIT)).value) {
      throw new ForbiddenException({
        code: MY_PROFILE_ERROR_CODES.profileLocked,
        message: 'Your organisation does not let people change their name.',
      });
    }
    const name: HumanName = {
      ...parsed.data,
      displayName: `${parsed.data.givenName} ${parsed.data.familyName}`,
    };
    const sub = ctx().userId;
    const holder = randomUUID();
    if (!(await this.lease.claim(sub, holder))) throw busy();
    try {
      try {
        await this.zitadel.updateHumanName(sub, name);
      } catch (error) {
        this.logger.warn(
          `own name not saved in ZITADEL: ${error instanceof Error ? error.name : 'error'}`,
        );
        throw new ServiceUnavailableException({
          code: 'unavailable',
          message: 'Your name could not be saved just now. Try again in a moment.',
        });
      }
      try {
        await this.mirrorName(p, name);
      } catch (error) {
        // ZITADEL has the name, so the change happened: answer it. The next users.sync copies the name here.
        this.logger.error({
          message: 'audit missing',
          action: 'users.name_changed',
          userId: p.userId,
          error: error instanceof Error ? error.name : 'error',
        });
        return await this.assemble(p, name, name.displayName);
      }
    } finally {
      await this.lease.release(sub, holder);
    }
    return await this.assemble(p, name);
  }

  /** The shown name here, under the user's row lock, audited as the caller. */
  private async mirrorName(p: Principal, name: HumanName): Promise<void> {
    const { scope, actor } = requestTx();
    await withTx(this.db, scope, actor, async (tx) => {
      const row = await this.store.findById(tx, scope, p.userId, true);
      if (row === null) throw new NotFoundException();
      if (row.displayName === name.displayName) return;
      await tx.execute(
        sql`UPDATE app.users SET display_name = ${name.displayName}, updated_at = now() WHERE id = ${p.userId}`,
      );
      await this.audit.record(tx, {
        action: 'users.name_changed',
        entityType: 'users',
        entityId: p.userId,
        before: { displayName: row.displayName },
        after: { displayName: name.displayName },
      });
    });
  }

  /** ZITADEL's names, or null when it cannot answer: the profile then shows the split local name. */
  private async zitadelName(zitadelUserId: string): Promise<HumanName | null> {
    try {
      const name = await this.zitadel.getHumanName(zitadelUserId);
      return name !== null && name.givenName !== '' ? name : null;
    } catch (error) {
      this.logger.warn(
        `own name not read from ZITADEL: ${error instanceof Error ? error.name : 'error'}`,
      );
      return null;
    }
  }

  /** `shownName` overrides the stored one when the write here failed after ZITADEL took the new name. */
  private async assemble(
    p: Principal,
    name: HumanName | null,
    shownName?: string,
  ): Promise<MyProfile> {
    const { scope, actor } = requestTx();
    const [selfEdit, row, picture] = await Promise.all([
      readSettingAt(this.db, scope, SELF_PROFILE_EDIT),
      this.db
        .select({ displayName: users.displayName })
        .from(users)
        .where(and(eq(users.tenantId, scope.tenantId), eq(users.id, p.userId)))
        .limit(1),
      this.images.ownPicture({ scope, actor, principal: p }),
    ]);
    const displayName = shownName ?? (row[0]?.displayName?.trim() || null);
    const names = name ?? splitDisplayName(displayName);
    return {
      id: p.userId,
      givenName: names.givenName,
      familyName: names.familyName,
      displayName,
      avatarDocumentId: picture.documentId,
      roles: [...ctx().roles],
      canEditName: selfEdit.value,
      picture: picture.rule,
    };
  }
}
