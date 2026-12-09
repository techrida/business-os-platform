// TDS registers (P7 unit F20): deducted from vendors and withheld by customers, with an audited CSV export.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { TdsRegistersController } from './tds-registers.controller';
import { TdsRegistersCaller, TdsRegistersService } from './tds-registers.service';

@Module({
  imports: [AuditModule],
  controllers: [TdsRegistersController],
  providers: [TdsRegistersService, TdsRegistersCaller],
})
export class TdsRegistersModule {}
