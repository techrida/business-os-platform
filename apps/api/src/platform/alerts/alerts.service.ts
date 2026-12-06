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
  raise(_scope: TxScope, _alert: AlertInput): Promise<{ sent: boolean }> {
    throw new Error('not implemented');
  }
}
