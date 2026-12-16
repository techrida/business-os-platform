import { z } from 'zod';

/**
 * Operator alert rules. A unit that adds a rule appends its key here, in its own PR
 * (webhooks.dead, integrations.dead, restore_drill.failed, invariants.failed, errors.rate).
 */
export const ALERT_RULES = [
  'queue.backlog',
  'queue.failed',
  'worker.heartbeat',
  'outbox.dead',
  'outbox.oldest',
  'backup.stale',
  'database.growth',
  'storage.growth',
  // X-S04: a webhook delivery turned dead (raised by the delivery drainer).
  'webhooks.dead',
  'integrations.dead',
  // X-G02: the weekly restore drill failed, or none finished for 8 days.
  'restore_drill.failed',
  // X-G13: the nightly invariants job found a broken invariant.
  'invariants.failed',
  // X-G13: the nightly copy of the audit chain tip (not a failure; mute it to stop the copies).
  'audit.anchor',
  // X-G14: more than 5 server errors in 5 minutes (raised by the API process).
  'errors.rate',
] as const;

export type AlertRule = (typeof ALERT_RULES)[number];

/**
 * The words the Alerts page shows for each rule. A unit that appends a rule to ALERT_RULES adds its label here
 * in the same PR; the Record type fails the build until it does.
 */
export const ALERT_RULE_LABELS: Record<AlertRule, string> = {
  'queue.backlog': 'A job queue is backing up',
  'queue.failed': 'A background job failed',
  'worker.heartbeat': 'The background worker stopped',
  'outbox.dead': 'An email failed every retry',
  'outbox.oldest': 'Emails are waiting too long',
  'backup.stale': 'Backups are late',
  'database.growth': 'Fast database growth and the monthly size report',
  'storage.growth': 'Stored files are growing fast',
  'webhooks.dead': 'A webhook delivery failed every retry',
  'integrations.dead': 'A call to a connected service failed every retry',
  'restore_drill.failed': 'The weekly restore drill failed or did not run',
  'invariants.failed': 'A nightly data check failed',
  'audit.anchor': 'Daily copy of the audit chain tip',
  'errors.rate': 'Many server errors',
};

/** The longest webhook address the page accepts. Sealed and base64-encoded it stays under the 2000 of the setting. */
export const ALERT_WEBHOOK_MAX = 1000;
/** The longest bot picture address the page accepts (R-65). */
export const ALERT_AVATAR_MAX = 1000;

export const AlertRuleSchema = z.enum(ALERT_RULES);

export const AlertSettingsDtoSchema = z.object({
  /** True when a Discord webhook is stored. The URL itself is never returned. */
  webhookSet: z.boolean(),
  /** Where alerts go now: the webhook saved here, else the server's BOS_ALERTS_DISCORD_WEBHOOK_URL, else nowhere (R-65). */
  webhookSource: z.enum(['settings', 'environment', 'none']),
  botName: z.string(),
  /** The name Discord shows: alertsBotName(botName, organisation name). */
  botNameShown: z.string(),
  /** The stored picture address; '' means the organisation logo. */
  botAvatarUrl: z.string(),
  /** The picture Discord gets: botAvatarUrl, else the organisation logo's public address, else null. */
  botAvatarShown: z.string().nullable(),
  mutedRules: z.array(AlertRuleSchema),
  rules: z.array(z.object({ key: AlertRuleSchema, label: z.string() })),
});
export type AlertSettingsDto = z.infer<typeof AlertSettingsDtoSchema>;

/** A string stores the webhook, `null` clears it, leaving it out keeps the stored one. */
export const UpdateAlertSettingsBodySchema = z
  .object({
    webhookUrl: z.string().max(2000).nullable().optional(),
    botName: z.string().trim().min(1).max(80).optional(),
    /** '' goes back to the organisation logo. */
    botAvatarUrl: z.string().trim().max(ALERT_AVATAR_MAX).optional(),
    mutedRules: z.array(AlertRuleSchema).max(ALERT_RULES.length).optional(),
  })
  .strict();
export type UpdateAlertSettingsBody = z.infer<typeof UpdateAlertSettingsBodySchema>;

export const AlertTestResultDtoSchema = z.object({
  ok: z.boolean(),
  error: z.string().nullable(),
});
export type AlertTestResultDto = z.infer<typeof AlertTestResultDtoSchema>;
