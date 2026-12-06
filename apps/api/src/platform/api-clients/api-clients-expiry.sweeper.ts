// The API client expiry job (worker only; X-S08 8l): every hour, closes clients past expires_at.
import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { DB, type Db } from '../db/db.module';
import { TenantRunner } from '../db/tenant-run';
import type { TxScope } from '../db/tx';
import { UsersStore } from '../users/users.store';
import { ZitadelAdminClient } from '../users/zitadel-admin.client';
import { API_CLIENTS_EXPIRY_QUEUE } from './api-clients.constants';

@Injectable()
export class ApiClientsExpirySweeper {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly users: UsersStore,
    private readonly zitadel: ZitadelAdminClient,
  ) {}

  runTenant(_scope: TxScope, _now: Date = new Date()): Promise<number> {
    throw new Error('not implemented');
  }
}

@Processor(API_CLIENTS_EXPIRY_QUEUE)
export class ApiClientsExpiryProcessor extends WorkerHost {
  constructor(
    private readonly tenants: TenantRunner,
    private readonly sweeper: ApiClientsExpirySweeper,
  ) {
    super();
  }

  process(_job: Job): Promise<void> {
    throw new Error('not implemented');
  }
}

@Injectable()
export class ApiClientsExpiryScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue(API_CLIENTS_EXPIRY_QUEUE) private readonly queue: Queue) {}

  onApplicationBootstrap(): Promise<void> {
    throw new Error('not implemented');
  }
}
