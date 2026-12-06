import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { AuthModule } from '../../platform/auth/auth.module';
import { SettingsModule } from '../../platform/settings/settings.module';
import { STEP_UP_MAX_AGE_SECONDS, stepUpMaxAgeFromEnv } from '../../platform/auth/step-up';
import { UsersCoreModule } from '../../platform/users/users.core.module';
import { ImagesModule } from '../images/images.module';
import { MeController } from './me.controller';
import { MyProfileController } from './my-profile.controller';
import { MyProfileService } from './my-profile.service';
import { MySecurityController } from './my-security.controller';
import { MySecurityService } from './my-security.service';
import { ShellController } from './shell.controller';

@Module({
  imports: [UsersCoreModule, AuditModule, AuthModule, ImagesModule, SettingsModule],
  controllers: [MeController, MyProfileController, MySecurityController, ShellController],
  providers: [
    MyProfileService,
    MySecurityService,
    // How recent a sign-in the authenticator app and the removals need, read as ApprovalsHttpModule reads it.
    {
      provide: STEP_UP_MAX_AGE_SECONDS,
      useFactory: () => stepUpMaxAgeFromEnv(process.env.STEP_UP_MAX_AGE_SECONDS),
    },
  ],
})
export class MeModule {}
