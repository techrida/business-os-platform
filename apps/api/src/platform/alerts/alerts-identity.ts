// The name and picture Discord shows for operator alerts (RESOLUTIONS-R3 R-65). One place decides them, for
// AlertsService.raise, the Settings > Alerts page and its test alert.
import type { DbTransaction } from '../db/db.module';
import type { TxScope } from '../db/tx';

export interface AlertsIdentity {
  username: string;
  avatarUrl: string | null;
}

/** Reads only, no network call: call it inside a READ_ONLY transaction. */
export async function readAlertsIdentity(
  _tx: DbTransaction,
  _scope: TxScope,
  _workspaceUrl: string | undefined,
): Promise<AlertsIdentity> {
  throw new Error('not implemented');
}

/** The stored address (trimmed) when not blank; else the organisation logo's public address when there is a logo and a workspace URL; else null. */
export function alertsAvatarUrl(
  _stored: string,
  _logoTenantId: string | null,
  _workspaceUrl: string | undefined,
): string | null {
  throw new Error('not implemented');
}
