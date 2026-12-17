// Finance worker module of modules/bank/statements (P7). Created empty by F00 and listed in WorkerModule; F18 fills it.
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { BANK_STATEMENT_QUEUE } from './bank-statement.constants';
import {
  BankStatementExpiryProcessor,
  BankStatementExpiryScheduler,
  BankStatementExpirySweeper,
} from './bank-statement-expiry.sweeper';

@Module({
  imports: [BullModule.registerQueue({ name: BANK_STATEMENT_QUEUE })],
  providers: [
    BankStatementExpirySweeper,
    BankStatementExpiryProcessor,
    BankStatementExpiryScheduler,
  ],
})
export class BankStatementWorkerModule {}
