// Serials (P7 unit S24): the serial register and the serial routes.
import { Module } from '@nestjs/common';

import { SerialsController } from './serials.controller';
import { SerialsCoreModule } from './serials.core.module';
import { SerialsReadCaller } from './serials-read.caller';
import { SerialsReadService } from './serials-read.service';

@Module({
  imports: [SerialsCoreModule],
  controllers: [SerialsController],
  providers: [SerialsReadService, SerialsReadCaller],
  exports: [SerialsCoreModule, SerialsReadCaller],
})
export class SerialsModule {}
