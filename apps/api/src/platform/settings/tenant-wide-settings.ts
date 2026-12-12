// Settings with one value per tenant (PROD-U34 F4). Settings are stored per entity, but a rule about a person, such as
// whether people may change their own name and picture, cannot depend on which entity the request acts in: someone
// with memberships in two entities would pick the one where it is on. These keys live on the tenant's default entity
// (app.organizations.is_default, the company's own record, where the company logo also lives: company-branding.ts),
// and every read and write of them resolves to it whatever X-Entity-Id says. When no default entity is visible (none
// exist without one, bootstrap creates it; under row-level security a lookup without the tenant set finds none), the
// request is refused: falling back to the request's own entity would let a subsidiary pass the "main company only"
// checks of its callers (X-T06).
import type { SettingKey, SettingValue } from '@bos/contracts';
import { ForbiddenException } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { Db, DbTransaction } from '../db/db.module';
import type { TxScope } from '../db/tx';
import { readSetting } from './settings.service';

const TENANT_WIDE: ReadonlySet<SettingKey> = new Set<SettingKey>([
  'users.self_profile_edit',
  'approvals.enforce_same_person_block',
  'alerts.discord_webhook',
  'alerts.bot_name',
  'alerts.muted_rules',
  'alerts.bot_avatar_url',
  'documents.scan_enabled',
  'documents.upload_budget_mb_per_day',
]);

/** Where `key` is stored for a request acting in `scope`. */
export async function settingScope(
  q: Db | DbTransaction,
  scope: TxScope,
  key: SettingKey,
): Promise<TxScope> {
  if (!TENANT_WIDE.has(key)) return scope;
  // Raw SQL like readSetting, so it runs on a pooled Db or a transaction the same way.
  const result = await q.execute<{ id: string }>(
    sql`SELECT id FROM app.organizations WHERE tenant_id = ${scope.tenantId}::uuid AND is_default LIMIT 1`,
  );
  const home = result.rows[0];
  if (home === undefined) {
    throw new ForbiddenException({
      code: 'forbidden',
      message: 'Change this setting while working in the main company.',
      reason: 'no_permission',
    });
  }
  return { tenantId: scope.tenantId, organizationId: home.id };
}

/** readSetting at the key's own scope. */
export async function readSettingAt<K extends SettingKey>(
  q: Db | DbTransaction,
  scope: TxScope,
  key: K,
): Promise<{ value: SettingValue<K>; version: number | null }> {
  return readSetting(q, await settingScope(q, scope, key), key);
}
