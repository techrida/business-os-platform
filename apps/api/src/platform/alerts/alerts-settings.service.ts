// Settings > Alerts (X-G05): read and change the alert settings, and send one test alert. The webhook is sealed
// with the field key before it is stored and is never returned. Every network call (the address guard, the
// Discord post) runs outside a transaction.
import {
  ALERT_RULE_LABELS,
  ALERT_RULES,
  ALERT_WEBHOOK_MAX,
  type AlertRule,
  type AlertSettingsDto,
  type AlertTestResultDto,
  UpdateAlertSettingsBodySchema,
} from '@bos/contracts';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';

import { AuditService } from '../audit/audit.service';
import { AppConfig } from '../config/config';
import { FieldCipher } from '../crypto/field-cipher';
import { DB, type Db } from '../db/db.module';
import { type Actor, READ_ONLY, type TxScope, withTx } from '../db/tx';
import { OutboundUrlRefusedError } from '../net/outbound-url.guard';
import { SettingsService } from '../settings/settings.service';
import { readSettingAt, settingScope } from '../settings/tenant-wide-settings';
import { type AlertsIdentity, readAlertsIdentity } from './alerts-identity';
import {
  DISCORD_OUTBOUND,
  type DiscordOutbound,
  DiscordSender,
  DiscordSendError,
} from './discord.sender';

export const ALERTS_WEBHOOK_FORMAT =
  'Enter the full Discord webhook address. It starts with https:// and has at most 1000 characters.';
export const ALERTS_WEBHOOK_NOT_PUBLIC =
  'This webhook address cannot be used: it must lead to a public server over https.';
export const ALERTS_NO_KEYRING =
  'This server cannot store the webhook: field encryption is not set up.';
export const ALERTS_MAIN_COMPANY = 'Change this setting while working in the main company.';
export const ALERTS_TEST_NO_WEBHOOK =
  'No webhook is saved here or set on the server. Save one first.';
export const ALERTS_AVATAR_FORMAT =
  'Enter the full https:// address of a picture, or leave it empty to use the organisation logo.';
export const ALERTS_TEST_CANNOT_OPEN =
  'The saved webhook cannot be opened. Enter it again and save.';
export const ALERTS_TEST_NOT_PUBLIC =
  'The saved webhook address does not lead to a public server over https. Enter another one.';
/** The test went to the server's BOS_ALERTS_DISCORD_WEBHOOK_URL (nothing is saved here) and the guard refused it. */
export const ALERTS_TEST_SERVER_NOT_PUBLIC =
  'The webhook set on the server does not lead to a public server over https. Save a webhook here to use instead.';
export const ALERTS_TEST_UNREACHABLE = 'Discord could not be reached. Try again in a moment.';
export const ALERTS_TEST_CONTENT =
  'Test alert from Business OS. If you can read this, alerts reach this channel.';

/** The cipher context of the sealed webhook, the same one AlertsService.raise opens it with. */
const WEBHOOK_CONTEXT = 'alerts.discord_webhook';
const DISCORD_ANSWERED = 'Discord answered ';

interface StoredAlertSettings {
  sealed: string;
  botName: string;
  muted: AlertRule[];
  avatar: string;
  identity: AlertsIdentity;
}

/** True when `raw` starts with https:// and parses as a URL. */
function isHttpsUrl(raw: string): boolean {
  if (!raw.startsWith('https://')) return false;
  try {
    new URL(raw);
    return true;
  } catch {
    return false;
  }
}

@Injectable()
export class AlertSettingsService {
  private readonly logger = new Logger(AlertSettingsService.name);
  private cipher: FieldCipher | undefined;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly config: AppConfig,
    @Inject(DISCORD_OUTBOUND) private readonly outbound: DiscordOutbound,
    private readonly sender: DiscordSender,
  ) {}

  async getSettings(scope: TxScope, actor: Actor): Promise<AlertSettingsDto> {
    const { sealed, botName, muted, avatar, identity } = await this.readStored(scope, actor);
    return {
      webhookSet: sealed !== '',
      webhookSource:
        sealed !== ''
          ? 'settings'
          : this.config.BOS_ALERTS_DISCORD_WEBHOOK_URL !== undefined
            ? 'environment'
            : 'none',
      botName,
      botNameShown: identity.username,
      botAvatarUrl: avatar,
      botAvatarShown: identity.avatarUrl,
      mutedRules: muted.filter((rule) => (ALERT_RULES as readonly string[]).includes(rule)),
      rules: ALERT_RULES.map((key) => ({ key, label: ALERT_RULE_LABELS[key] })),
    };
  }

  async updateSettings(scope: TxScope, actor: Actor, body: unknown): Promise<AlertSettingsDto> {
    const parsed = UpdateAlertSettingsBodySchema.safeParse(body);
    if (!parsed.success) {
      const fields = parsed.error.issues.map((i) => i.path.join('.') || '(root)');
      throw new BadRequestException(`Invalid alert settings: ${fields.join(', ')}`);
    }
    const { webhookUrl, botName, botAvatarUrl, mutedRules } = parsed.data;

    // All alert keys are tenant-wide, so one key decides for all. Read inside a transaction: the default entity
    // lookup needs the tenant set on the connection once app.organizations has its tenant rule.
    const home = await withTx(
      this.db,
      scope,
      actor,
      (tx) => settingScope(tx, scope, 'alerts.bot_name'),
      READ_ONLY,
    );
    if (home.organizationId !== scope.organizationId) {
      throw new ForbiddenException({
        code: 'forbidden',
        message: ALERTS_MAIN_COMPANY,
        reason: 'no_permission',
      });
    }

    let sealedWebhook: string | undefined;
    if (webhookUrl === null) sealedWebhook = '';
    if (typeof webhookUrl === 'string') {
      const raw = webhookUrl.trim();
      if (!raw.startsWith('https://')) throw new BadRequestException(ALERTS_WEBHOOK_FORMAT);
      let url: string;
      try {
        url = new URL(raw).href;
      } catch {
        throw new BadRequestException(ALERTS_WEBHOOK_FORMAT);
      }
      // Measure what is sealed: percent-encoding can make the normalised address far longer than the typed one.
      if (url.length > ALERT_WEBHOOK_MAX) throw new BadRequestException(ALERTS_WEBHOOK_FORMAT);
      try {
        await this.outbound.guard(url);
      } catch (error) {
        if (error instanceof OutboundUrlRefusedError) {
          throw new BadRequestException(ALERTS_WEBHOOK_NOT_PUBLIC);
        }
        throw error;
      }
      const cipher = this.openCipher();
      if (cipher === null) throw new ServiceUnavailableException(ALERTS_NO_KEYRING);
      sealedWebhook = cipher.encrypt(url, WEBHOOK_CONTEXT).toString('base64');
    }

    // No guard and no DNS: Discord fetches the picture, this server never does.
    if (botAvatarUrl !== undefined && botAvatarUrl !== '' && !isHttpsUrl(botAvatarUrl)) {
      throw new BadRequestException(ALERTS_AVATAR_FORMAT);
    }

    if (
      sealedWebhook !== undefined ||
      botName !== undefined ||
      botAvatarUrl !== undefined ||
      mutedRules !== undefined
    ) {
      // The settings trigger writes one audit row per changed key, so no extra audit.record here.
      await withTx(this.db, home, actor, async (tx) => {
        if (sealedWebhook !== undefined) {
          await this.settings.set(tx, 'alerts.discord_webhook', sealedWebhook);
        }
        if (botName !== undefined) await this.settings.set(tx, 'alerts.bot_name', botName);
        if (botAvatarUrl !== undefined) {
          await this.settings.set(tx, 'alerts.bot_avatar_url', botAvatarUrl);
        }
        if (mutedRules !== undefined) {
          await this.settings.set(tx, 'alerts.muted_rules', [...new Set(mutedRules)]);
        }
      });
    }
    return this.getSettings(scope, actor);
  }

  /** Sends one test message. Ignores the muted rules and the dedupe claim of AlertsService.raise. */
  async sendTest(scope: TxScope, actor: Actor): Promise<AlertTestResultDto> {
    const { sealed, identity } = await this.readStored(scope, actor);

    // No transaction is open while the address is opened and the message is posted.
    let error: string | null = null;
    let url: string | undefined;
    if (sealed === '') {
      url = this.config.BOS_ALERTS_DISCORD_WEBHOOK_URL;
      if (url === undefined) error = ALERTS_TEST_NO_WEBHOOK;
    } else {
      const cipher = this.openCipher();
      if (cipher === null) {
        error = ALERTS_NO_KEYRING;
      } else {
        try {
          url = cipher.decrypt(Buffer.from(sealed, 'base64'), WEBHOOK_CONTEXT);
        } catch {
          error = ALERTS_TEST_CANNOT_OPEN;
        }
      }
    }
    if (url !== undefined) {
      try {
        await this.sender.send(url, {
          username: identity.username,
          content: ALERTS_TEST_CONTENT,
          ...(identity.avatarUrl === null ? {} : { avatarUrl: identity.avatarUrl }),
        });
      } catch (caught) {
        if (caught instanceof OutboundUrlRefusedError) {
          error = sealed === '' ? ALERTS_TEST_SERVER_NOT_PUBLIC : ALERTS_TEST_NOT_PUBLIC;
        } else if (
          caught instanceof DiscordSendError &&
          caught.message.startsWith(DISCORD_ANSWERED)
        ) {
          error = `${caught.message}.`;
        } else {
          error = ALERTS_TEST_UNREACHABLE;
          this.logger.warn(
            `alert test was not delivered: ${caught instanceof Error ? caught.name : 'unknown'}`,
          );
        }
      }
    }

    const ok = error === null;
    await withTx(this.db, scope, actor, (tx) =>
      this.audit.record(tx, {
        action: 'alerts.test',
        entityType: 'alert_settings',
        entityId: scope.tenantId,
        meta: { ok, error },
      }),
    );
    return { ok, error };
  }

  /** One read-only transaction for every stored value and the identity Discord shows. */
  private readStored(scope: TxScope, actor: Actor): Promise<StoredAlertSettings> {
    return withTx(
      this.db,
      scope,
      actor,
      async (tx) => ({
        sealed: (await readSettingAt(tx, scope, 'alerts.discord_webhook')).value,
        botName: (await readSettingAt(tx, scope, 'alerts.bot_name')).value,
        muted: (await readSettingAt(tx, scope, 'alerts.muted_rules')).value,
        avatar: (await readSettingAt(tx, scope, 'alerts.bot_avatar_url')).value,
        identity: await readAlertsIdentity(tx, scope, this.config.WORKSPACE_PUBLIC_URL),
      }),
      READ_ONLY,
    );
  }

  private openCipher(): FieldCipher | null {
    if (this.config.FIELD_ENC_KEYS === undefined) return null;
    this.cipher ??= new FieldCipher(this.config.FIELD_ENC_KEYS);
    return this.cipher;
  }
}
