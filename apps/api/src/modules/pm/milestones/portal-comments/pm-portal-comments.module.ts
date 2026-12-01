// The staff side of the project's customer thread (P5-U4 stream D). PmCaller is listed here because a provider of
// PmModule is not visible inside the modules it imports.
import { Module } from '@nestjs/common';

import { PmCaller } from '../../pm.caller';
import { PmPortalCommentsController } from './pm-portal-comments.controller';
import { PmPortalCommentsService } from './pm-portal-comments.service';

@Module({
  controllers: [PmPortalCommentsController],
  providers: [PmPortalCommentsService, PmCaller],
})
export class PmPortalCommentsModule {}
