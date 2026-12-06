// The name and picture Discord shows for operator alerts (RESOLUTIONS-R3 R-65). One place decides them, for
// AlertsService.raise, the Settings > Alerts page and its test alert.
import { organizations } from '@bos/db';
import { and, eq } from 'drizzle-orm';

import type { DbTransaction } from '../db/db.module';
import type { TxScope } from '../db/tx';
import { buildLogoUrl } from '../notify/templates';
import { readBranding } from '../settings/company-branding';
import { readSettingAt } from '../settings/tenant-wide-settings';
import { alertsBotName } from './alerts.constants';

export interface AlertsIdentity {
  username: string;
  avatarUrl: string | null;
}

/** Reads only, no network call: call it inside a READ_ONLY transaction. */
export async function readAlertsIdentity(
  tx: DbTransaction,
  scope: TxScope,
  workspaceUrl: string | undefined,
): Promise<AlertsIdentity> {
  const storedName = (await readSettingAt(tx, scope, 'alerts.bot_name')).value;
  const storedAvatar = (await readSettingAt(tx, scope, 'alerts.bot_avatar_url')).value;
  const orgName =
    (
      await tx
        .select({ name: organizations.name })
        .from(organizations)
        .where(and(eq(organizations.tenantId, scope.tenantId), eq(organizations.isDefault, true)))
        .limit(1)
    )[0]?.name ?? '';
  const branding = await readBranding(tx, scope);
  return {
    username: alertsBotName(storedName, orgName),
    avatarUrl: alertsAvatarUrl(storedAvatar, branding.logo?.tenantId ?? null, workspaceUrl),
  };
}

/** The stored address (trimmed) when not blank; else the organisation logo's public address when there is a logo and a workspace URL; else null. */
export function alertsAvatarUrl(
  stored: string,
  logoTenantId: string | null,
  workspaceUrl: string | undefined,
): string | null {
  const own = stored.trim();
  if (own !== '') return own;
  return logoTenantId !== null && workspaceUrl !== undefined
    ? buildLogoUrl(workspaceUrl, { tenantId: logoTenantId })
    : null;
}
