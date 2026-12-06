import { Global, Module } from '@nestjs/common';

/** Domain events for outside systems. Global, like DbModule, so any module can inject EventsService (unit X-S03 adds it). */
@Global()
@Module({})
export class EventsModule {}
