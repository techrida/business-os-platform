import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { AuthModule } from '../../platform/auth/auth.module';
import { SettingsModule } from '../../platform/settings/settings.module';
import { STEP_UP_MAX_AGE_SECONDS, stepUpMaxAgeFromEnv } from '../../platform/auth/step-up';
import { UsersCoreModule } from '../../platform/users/users.core.module';
import { EmployeesModule } from '../employees/employees.module';
import { ImagesModule } from '../images/images.module';
import { MeController } from './me.controller';
import { MyEmployeeController } from './my-employee.controller';
import { MyProfileController } from './my-profile.controller';
import { MyProfileService } from './my-profile.service';
import { MySecurityController } from './my-security.controller';
import { MySecurityService } from './my-security.service';
import { MySessionsController } from './my-sessions.controller';
import { MySessionsService } from './my-sessions.service';
import { MyTelemetryController } from './my-telemetry.controller';
import { MyTelemetryService } from './my-telemetry.service';
import { SessionDirectory, ValkeySessionDirectory } from './session-directory';
import { ShellController } from './shell.controller';
import { WorkSummaryController } from './work-summary.controller';
import { WorkSummaryModule } from './work-summary.module';

@Module({
  imports: [
    UsersCoreModule,
    AuditModule,
    AuthModule,
    ImagesModule,
    SettingsModule,
    EmployeesModule,
    WorkSummaryModule,
  ],
  controllers: [
    MeController,
    MyProfileController,
    MySecurityController,
    MySessionsController,
    MyTelemetryController,
    ShellController,
    MyEmployeeController,
    WorkSummaryController,
  ],
  providers: [
    MyProfileService,
    MySecurityService,
    MySessionsService,
    MyTelemetryService,
    { provide: SessionDirectory, useClass: ValkeySessionDirectory },
    // How recent a sign-in the authenticator app and the removals need, read as ApprovalsHttpModule reads it.
    {
      provide: STEP_UP_MAX_AGE_SECONDS,
      useFactory: () => stepUpMaxAgeFromEnv(process.env.STEP_UP_MAX_AGE_SECONDS),
    },
  ],
  exports: [WorkSummaryModule],
})
export class MeModule {}
