// The "My work" tile registry (P7 unit H02): one WorkSummaryService for the whole API, so a tile registered by any
// People module is seen by the work summary route.
import { Module } from '@nestjs/common';

import { WorkSummaryService } from './work-summary.service';

@Module({ providers: [WorkSummaryService], exports: [WorkSummaryService] })
export class WorkSummaryModule {}
