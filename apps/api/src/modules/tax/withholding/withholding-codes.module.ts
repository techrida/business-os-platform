// Withholding (TDS) codes (P7 unit F20): the bill-entry lookup moved from quotations/reference, and the Settings editor.
import { Module } from '@nestjs/common';

import { AuditModule } from '../../../platform/audit/audit.module';
import { WithholdingCodesCaller } from './withholding-codes.caller';
import { WithholdingCodesController } from './withholding-codes.controller';
import { WithholdingCodesService } from './withholding-codes.service';

@Module({
  imports: [AuditModule],
  controllers: [WithholdingCodesController],
  providers: [WithholdingCodesService, WithholdingCodesCaller],
})
export class WithholdingCodesModule {}
