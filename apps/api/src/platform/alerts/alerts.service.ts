// Raises one operator alert: reads the tenant's alert settings, picks the webhook (the stored one, else the global one
// from BOS_ALERTS_DISCORD_WEBHOOK_URL, R-65), claims the occurrence so it is sent once, and posts it to Discord.
// Callers in other units call raise inside their own flow, so it never throws.
import { ALERT_RULES, type AlertRule } from '@bos/contracts';
import { organizations } from '@bos/db';
import { Injectable, Logger } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';

import { CoreConfig } from '../config/config';
import { FieldCipher } from '../crypto/field-cipher';
import { TenantRunner } from '../db/tenant-run';
import { READ_ONLY, systemActor, type TxScope } from '../db/tx';
import { OutboundUrlRefusedError } from '../net/outbound-url.guard';
import { readSettingAt } from '../settings/tenant-wide-settings';
import { ALERT_MESSAGE_MAX, ALERTS_JOB_PREFIX, alertsBotName } from './alerts.constants';
import { AlertsMetrics } from './alerts.metrics';
import { AlertsStore } from './alerts.store';
import { DiscordSender, DiscordSendError } from './discord.sender';

export interface AlertInput {
  rule: AlertRule;
  /** One plain sentence. No secret, no customer data. */
  message: string;
  /** Names the occurrence, so a rule fires once: for example `outbox.dead:<outbox id>`. */
  dedupeKey: string;
  correlationId?: string;
}

const KNOWN_RULES: ReadonlySet<string> = new Set(ALERT_RULES);

@Injectable()
export class AlertsService {
  private readonly logger = new Logger(AlertsService.name);
  private cipher: FieldCipher | undefined;
  /** The missing-keyring error is logged once per process, not once a minute. */
  private missingKeyringLogged = false;

  constructor(
    private readonly tenants: TenantRunner,
    private readonly config: CoreConfig,
    private readonly store: AlertsStore,
    private readonly sender: DiscordSender,
    private readonly metrics: AlertsMetrics,
  ) {}

  /** Sends to Discord unless the rule is muted or there is no webhook (none stored and BOS_ALERTS_DISCORD_WEBHOOK_URL unset). Never throws. */
  async raise(scope: TxScope, alert: AlertInput): Promise<{ sent: boolean }> {
    try {
      if (!KNOWN_RULES.has(alert.rule)) {
        this.logger.warn('unknown alert rule');
        return { sent: false };
      }
      const actor = systemActor(ALERTS_JOB_PREFIX, alert.correlationId);
      // One read-only transaction, and no network call inside it.
      const { muted, sealed, storedBotName, organizationName } = await this.tenants.runInTenant(
        scope,
        actor,
        async (tx) => ({
          muted: (await readSettingAt(tx, scope, 'alerts.muted_rules')).value,
          sealed: (await readSettingAt(tx, scope, 'alerts.discord_webhook')).value,
          storedBotName: (await readSettingAt(tx, scope, 'alerts.bot_name')).value,
          organizationName:
            (
              await tx
                .select({ name: organizations.name })
                .from(organizations)
                .where(
                  and(
                    eq(organizations.tenantId, scope.tenantId),
                    eq(organizations.isDefault, true),
                  ),
                )
                .limit(1)
            )[0]?.name ?? '',
        }),
        READ_ONLY,
      );
      const botName = alertsBotName(storedBotName, organizationName);
      if (muted.includes(alert.rule)) return { sent: false };

      // R-65: a stored webhook always wins over the environment variable.
      let url: string;
      if (sealed === '') {
        const global = this.config.BOS_ALERTS_DISCORD_WEBHOOK_URL;
        if (global === undefined) return { sent: false };
        url = global;
      } else {
        const keyring = this.config.FIELD_ENC_KEYS;
        if (keyring === undefined) {
          if (!this.missingKeyringLogged) {
            this.missingKeyringLogged = true;
            this.logger.error(
              'alerts: FIELD_ENC_KEYS is not set in this process; the Discord webhook cannot be opened',
            );
          }
          return { sent: false };
        }
        this.cipher ??= new FieldCipher(keyring);
        url = this.cipher.decrypt(Buffer.from(sealed, 'base64'), 'alerts.discord_webhook');
      }

      let claimed: boolean;
      try {
        claimed = await this.store.claimOccurrence(scope.tenantId, alert.dedupeKey);
      } catch {
        // A Valkey outage must not silence alerts: a repeat is better than nothing.
        this.logger.warn('alert dedupe store unavailable; sending without it');
        claimed = true;
      }
      if (!claimed) return { sent: false };

      const content =
        `[${alert.rule}] ${alert.message.slice(0, ALERT_MESSAGE_MAX)}` +
        (alert.correlationId === undefined ? '' : ` (ref ${alert.correlationId})`);
      try {
        await this.sender.send(url, { username: botName, content });
      } catch (error) {
        // Give the occurrence back, so the next tick tries again.
        await this.store.releaseOccurrence(scope.tenantId, alert.dedupeKey).catch(() => undefined);
        // Only these two carry fixed texts; any other message could hold the webhook address.
        const reason =
          error instanceof OutboundUrlRefusedError || error instanceof DiscordSendError
            ? error.message
            : error instanceof Error
              ? error.name
              : 'unknown';
        this.logger.warn(`alert ${alert.rule} was not delivered: ${reason}`);
        return { sent: false };
      }
      this.metrics.recordSent(alert.rule);
      return { sent: true };
    } catch (error) {
      this.logger.error(
        `alert ${alert.rule} could not be raised: ${error instanceof Error ? error.name : 'unknown'}`,
      );
      return { sent: false };
    }
  }
}
