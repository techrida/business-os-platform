// Serials (P7 unit S24): the serial register and the serial routes.
import { Module } from '@nestjs/common';

import { SerialsCoreModule } from './serials.core.module';

@Module({
  imports: [SerialsCoreModule],
  exports: [SerialsCoreModule],
})
export class SerialsModule {}
