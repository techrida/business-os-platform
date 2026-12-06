import { Global, Module } from '@nestjs/common';

import { EventsService } from './events.service';

/** Domain events for outside systems. Global, like DbModule, so any module can inject EventsService (unit X-S03 adds it). */
@Global()
@Module({
  providers: [EventsService],
  exports: [EventsService],
})
export class EventsModule {}
