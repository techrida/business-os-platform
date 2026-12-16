// Prometheus metrics for operator alerts. Both classes register on MetricsService's private registry (not
// prom-client's global one), so two Nest apps in one process (tests do this) never collide on a metric name.
import type { AlertRule } from '@bos/contracts';
import { Injectable } from '@nestjs/common';
import { Counter, Gauge } from 'prom-client';

import { MetricsService } from '../obs/metrics.service';
import type { BackupKind } from './alerts.constants';

/** Counter for both processes (provided by AlertsModule). */
@Injectable()
export class AlertsMetrics {
  private readonly sent: Counter<'rule'>;

  constructor(metrics: MetricsService) {
    this.sent = new Counter({
      name: 'alerts_sent_total',
      help: 'Operator alerts sent to Discord, by rule.',
      labelNames: ['rule'] as const,
      registers: [metrics.registry],
    });
  }

  recordSent(rule: AlertRule): void {
    this.sent.inc({ rule });
  }
}

/** Gauges only the worker fills (provided by AlertsWorkerModule). */
@Injectable()
export class OpsGauges {
  private readonly queueJobs: Gauge<'queue' | 'state'>;
  private readonly outboxRows: Gauge<'status'>;
  private readonly outboxOldest: Gauge;
  private readonly backupLastSuccess: Gauge<'kind'>;
  private readonly databaseSize: Gauge;
  private readonly fileStoreSize: Gauge;

  constructor(metrics: MetricsService) {
    const registers = [metrics.registry];
    this.queueJobs = new Gauge({
      name: 'queue_jobs',
      help: 'Jobs in each BullMQ queue, by state (waiting, active, delayed, failed).',
      labelNames: ['queue', 'state'] as const,
      registers,
    });
    this.outboxRows = new Gauge({
      name: 'outbox_rows',
      help: 'Rows in app.outbox, by status, summed over tenants.',
      labelNames: ['status'] as const,
      registers,
    });
    this.outboxOldest = new Gauge({
      name: 'outbox_oldest_pending_seconds',
      help: 'Age in seconds of the oldest unsent outbox row (0 when none waits).',
      registers,
    });
    this.backupLastSuccess = new Gauge({
      name: 'backup_last_success_seconds',
      help: 'Unix time of the last successful backup, by kind (database, files).',
      labelNames: ['kind'] as const,
      registers,
    });
    this.databaseSize = new Gauge({
      name: 'database_size_bytes',
      help: 'Size of the application database in bytes.',
      registers,
    });
    this.fileStoreSize = new Gauge({
      name: 'file_store_size_bytes',
      help: 'Sum of stored file version sizes in bytes, over all tenants.',
      registers,
    });
  }

  setQueueJobs(
    queue: string,
    state: 'waiting' | 'active' | 'delayed' | 'failed',
    value: number,
  ): void {
    this.queueJobs.set({ queue, state }, value);
  }

  setOutboxRows(
    status: 'pending' | 'sending' | 'sent' | 'dead' | 'cancelled',
    value: number,
  ): void {
    this.outboxRows.set({ status }, value);
  }

  setOutboxOldestPendingSeconds(value: number): void {
    this.outboxOldest.set(value);
  }

  setBackupLastSuccess(kind: BackupKind, epochSeconds: number): void {
    this.backupLastSuccess.set({ kind }, epochSeconds);
  }

  setDatabaseSizeBytes(value: number): void {
    this.databaseSize.set(value);
  }

  setFileStoreSizeBytes(value: number): void {
    this.fileStoreSize.set(value);
  }
}
