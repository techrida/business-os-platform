// Work items of a project (US-209). PmCaller is listed here as well as by the other PM sub-modules: a provider of
// PmModule is not visible inside the modules it imports. AuthzModule and DbModule are global.
import { Module } from '@nestjs/common';

import { PmCaller } from '../pm.caller';
import {
  PmWorkItemActivityController,
  PmWorkItemViewsController,
} from './pm-work-item-activity.controller';
import { PmWorkItemActivityService } from './pm-work-item-activity.service';
import { PmWorkItemsController } from './pm-work-items.controller';
import { PmWorkItemsService } from './pm-work-items.service';

@Module({
  controllers: [PmWorkItemsController, PmWorkItemActivityController, PmWorkItemViewsController],
  providers: [PmCaller, PmWorkItemsService, PmWorkItemActivityService],
  exports: [PmWorkItemsService, PmWorkItemActivityService],
})
export class PmWorkItemsModule {}
