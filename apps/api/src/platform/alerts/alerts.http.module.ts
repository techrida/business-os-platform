import { Module } from '@nestjs/common';

import { AuditModule } from '../audit/audit.module';
import { assertPublicHttpsUrl } from '../net/outbound-url.guard';
import { postJsonPinned } from '../net/pinned-https';
import { SettingsModule } from '../settings/settings.module';
import { AlertSettingsService } from './alerts-settings.service';
import { AlertsController } from './alerts.controller';
import { DISCORD_OUTBOUND, DiscordSender } from './discord.sender';

// The Settings > Alerts routes. Kept apart from AlertsModule (X-G04) so the API process does not open the alert
// dedupe store's Valkey connection: the routes need only the settings, the audit trail and the Discord sender.
@Module({
  imports: [SettingsModule, AuditModule],
  controllers: [AlertsController],
  providers: [
    { provide: DISCORD_OUTBOUND, useValue: { guard: assertPublicHttpsUrl, post: postJsonPinned } },
    DiscordSender,
    AlertSettingsService,
  ],
})
export class AlertsHttpModule {}
