// Settings > Alerts (X-G05): read and change the alert settings, and send one test alert. The webhook is sealed
// with the field key before it is stored and is never returned. Every network call (the address guard, the
// Discord post) runs outside a transaction.
import type { AlertSettingsDto, AlertTestResultDto } from '@bos/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { AuditService } from '../audit/audit.service';
import { AppConfig } from '../config/config';
import type { FieldCipher } from '../crypto/field-cipher';
import { DB, type Db } from '../db/db.module';
import type { Actor, TxScope } from '../db/tx';
import { SettingsService } from '../settings/settings.service';
import { DISCORD_OUTBOUND, type DiscordOutbound, DiscordSender } from './discord.sender';

export const ALERTS_WEBHOOK_FORMAT =
  'Enter the full Discord webhook address. It starts with https:// and has at most 1000 characters.';
export const ALERTS_WEBHOOK_NOT_PUBLIC =
  'This webhook address cannot be used: it must lead to a public server over https.';
export const ALERTS_NO_KEYRING = 'This server cannot store the webhook: field encryption is not set up.';
export const ALERTS_MAIN_COMPANY = 'Change this setting while working in the main company.';
export const ALERTS_TEST_NO_WEBHOOK = 'No webhook is saved here or set on the server. Save one first.';
export const ALERTS_AVATAR_FORMAT =
  'Enter the full https:// address of a picture, or leave it empty to use the organisation logo.';
export const ALERTS_TEST_CANNOT_OPEN = 'The saved webhook cannot be opened. Enter it again and save.';
export const ALERTS_TEST_NOT_PUBLIC =
  'The saved webhook address does not lead to a public server over https. Enter another one.';
export const ALERTS_TEST_UNREACHABLE = 'Discord could not be reached. Try again in a moment.';
export const ALERTS_TEST_CONTENT =
  'Test alert from Business OS. If you can read this, alerts reach this channel.';

@Injectable()
export class AlertSettingsService {
  private cipher: FieldCipher | undefined;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly config: AppConfig,
    @Inject(DISCORD_OUTBOUND) private readonly outbound: DiscordOutbound,
    private readonly sender: DiscordSender,
  ) {}

  getSettings(_scope: TxScope, _actor: Actor): Promise<AlertSettingsDto> {
    throw new Error('not implemented');
  }

  updateSettings(_scope: TxScope, _actor: Actor, _body: unknown): Promise<AlertSettingsDto> {
    throw new Error('not implemented');
  }

  sendTest(_scope: TxScope, _actor: Actor): Promise<AlertTestResultDto> {
    throw new Error('not implemented');
  }
}
