import { Module } from '@nestjs/common';

import { AuditModule } from '../../platform/audit/audit.module';
import { UsersCoreModule } from '../../platform/users/users.core.module';
import { ImagesModule } from '../images/images.module';
import { MeController } from './me.controller';
import { MyProfileController } from './my-profile.controller';
import { MyProfileService } from './my-profile.service';

@Module({
  imports: [UsersCoreModule, AuditModule, ImagesModule],
  controllers: [MeController, MyProfileController],
  providers: [MyProfileService],
})
export class MeModule {}
