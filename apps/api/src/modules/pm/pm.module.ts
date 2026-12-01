// Project management (P5-U4): work items, PM configuration and milestones, each in its own sub-module so the three
// can be built side by side. This module only gathers them; re-exporting the sub-modules exports whatever services
// they export (P5-U7 uses the milestone sign-off and the customer document link). Not yet in AppModule: the lead
// wires it.
import { Module } from '@nestjs/common';

import { PmConfigModule } from './config/pm-config.module';
import { PmMilestonesModule } from './milestones/pm-milestones.module';
import { PmWorkItemsModule } from './work-items/pm-work-items.module';

@Module({
  imports: [PmWorkItemsModule, PmConfigModule, PmMilestonesModule],
  exports: [PmWorkItemsModule, PmConfigModule, PmMilestonesModule],
})
export class PmModule {}
