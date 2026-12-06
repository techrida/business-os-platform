// The API client expiry job in the worker (X-S08). The lead's wire PR imports it in worker.module.ts.
import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';

import { UsersCoreModule } from '../users/users.core.module';
import {
  ApiClientsExpiryProcessor,
  ApiClientsExpiryScheduler,
  ApiClientsExpirySweeper,
} from './api-clients-expiry.sweeper';
import { API_CLIENTS_EXPIRY_QUEUE } from './api-clients.constants';

@Module({
  imports: [UsersCoreModule, BullModule.registerQueue({ name: API_CLIENTS_EXPIRY_QUEUE })],
  providers: [ApiClientsExpirySweeper, ApiClientsExpiryProcessor, ApiClientsExpiryScheduler],
})
export class ApiClientsWorkerModule {}
