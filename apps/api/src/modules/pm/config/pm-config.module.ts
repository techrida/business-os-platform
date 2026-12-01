// A project's PM configuration: workflow states, labels, cycles and saved views. PmCaller is listed here because a
// provider of PmModule is not visible inside the modules it imports.
import { Module } from '@nestjs/common';

import { PmCaller } from '../pm.caller';
import {
  PmCyclesController,
  PmLabelsController,
  PmStatesController,
  PmViewsController,
} from './pm-config.controller';
import { PmCyclesService } from './pm-cycles.service';
import { PmLabelsService } from './pm-labels.service';
import { PmStatesService } from './pm-states.service';
import { PmViewsService } from './pm-views.service';

@Module({
  controllers: [PmStatesController, PmLabelsController, PmCyclesController, PmViewsController],
  providers: [PmCaller, PmStatesService, PmLabelsService, PmCyclesService, PmViewsService],
  exports: [PmStatesService, PmLabelsService, PmCyclesService, PmViewsService],
})
export class PmConfigModule {}
