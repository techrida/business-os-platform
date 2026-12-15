import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { Queue } from 'bullmq';

import { AlertsService } from '../alerts/alerts.service';
import { AuditService } from '../audit/audit.service';
import { TenantRunner } from '../db/tenant-run';
import type { TxScope } from '../db/tx';
import { STORAGE_ADAPTER, type StorageAdapter } from '../documents/storage.adapter';

export interface InvariantsRunResult {
  tenants: number;
  /** Findings over all tenants. */
  findings: number;
  /** Checks that threw, over all tenants. */
  errors: number;
  /** Anchors Discord accepted. */
  anchorsSent: number;
  failedTenants: number;
}

/** The chain tip of one tenant, or null when the tenant has no audit entry this month. */
export interface ChainTip {
  /** 'YYYY-MM' */
  month: string;
  seq: number;
  /** Lowercase hex of the SHA-256. */
  hash: string;
}

@Injectable()
export class InvariantsRunner {
  constructor(
    private readonly tenants: TenantRunner,
    private readonly audit: AuditService,
    private readonly alerts: AlertsService,
    @Inject(STORAGE_ADAPTER) private readonly storage: StorageAdapter,
  ) {}

  /** One run over every tenant. `now` is a parameter so tests fix the day. */
  async run(_now = new Date()): Promise<InvariantsRunResult> {
    throw new Error('not implemented');
  }

  /** The newest audit entry of the tenant in the UTC month of `now`. */
  async chainTip(_scope: TxScope, _now: Date): Promise<ChainTip | null> {
    throw new Error('not implemented');
  }
}

/** Registers the nightly job on SYSTEM_QUEUE. upsertJobScheduler is idempotent. */
@Injectable()
export class InvariantsScheduler implements OnApplicationBootstrap {
  constructor(@InjectQueue('system') private readonly queue: Queue) {}

  async onApplicationBootstrap(): Promise<void> {
    throw new Error('not implemented');
  }
}
