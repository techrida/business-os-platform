// Operator alerts (X-G04): the worker job alerts.tick checks the system once a minute and posts to the operator's
// Discord channel when a rule is broken. Each occurrence is sent once.

export const ALERTS_QUEUE = 'alerts';
export const ALERTS_TICK_JOB = 'alerts.tick';
/** The job name after the `system:` prefix of the actor id. */
export const ALERTS_JOB_PREFIX = 'alerts';
export const ALERTS_TICK_EVERY_MS = 60_000;

export const BACKUP_KINDS = ['database', 'files'] as const;
export type BackupKind = (typeof BACKUP_KINDS)[number];

/** How long one occurrence stays "already sent". A condition that still stands is sent again after this. */
export const ALERT_DEDUPE_TTL_SECONDS = 86_400;
export const ALERT_DEDUPE_KEY_MAX = 200;
export const ALERT_MESSAGE_MAX = 1_500;
/** Daily size samples older than this many days are dropped. */
export const SIZE_SAMPLE_KEEP_DAYS = 400;

/** X-P10's default of `alerts.bot_name`. A stored name equal to it, or blank, means "name the bot after the organisation" (RESOLUTIONS-R3 R-65). */
export const ALERTS_BOT_NAME_PLACEHOLDER = 'Business OS';
/** Discord's limit on a webhook username. */
export const ALERTS_BOT_NAME_MAX = 80;

/** The name Discord shows: the stored name, or "<organisation name> OS Bot" while the setting is blank or still X-P10's default (R-65). */
export function alertsBotName(stored: string, organizationName: string): string {
  const name = stored.trim();
  if (name !== '' && name !== ALERTS_BOT_NAME_PLACEHOLDER) return name;
  const org = organizationName.trim();
  return org === '' ? ALERTS_BOT_NAME_PLACEHOLDER : `${org} OS Bot`.slice(0, ALERTS_BOT_NAME_MAX);
}
