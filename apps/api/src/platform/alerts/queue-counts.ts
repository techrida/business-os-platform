// Job counts of every BullMQ queue this process registered. It only reads the Queue objects Nest already built:
// it never creates a queue or a connection, so a queue a later unit registers in the worker is found with no change.
import { Injectable, Logger } from '@nestjs/common';
import { DiscoveryService, ModulesContainer } from '@nestjs/core';
import { Queue } from 'bullmq';

/** Kept here, not in alert-rules.ts, so the two files do not import each other. alert-rules.ts re-exports it. */
export const QUEUE_FAILED_WINDOW_SECONDS = 300;
/** Failed jobs read per queue to find the recent ones. */
const FAILED_JOBS_READ = 20;

export interface QueueCounts {
  queue: string;
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
  /** Failed jobs that finished inside the last QUEUE_FAILED_WINDOW_SECONDS, newest first. */
  recentFailed: readonly { jobId: string; jobName: string; finishedAtMs: number }[];
}

export interface QueueCountsSource {
  read(nowMs: number): Promise<QueueCounts[]>;
}
export const QUEUE_COUNTS_SOURCE = Symbol('QUEUE_COUNTS_SOURCE');

/** Counts of one queue. Exported for the integration test. */
export function readQueueCounts(_queue: Queue, _nowMs: number): Promise<QueueCounts> {
  throw new Error('not implemented');
}

/** Reads every BullMQ queue registered in this process. */
@Injectable()
export class BullQueueCounts implements QueueCountsSource {
  private readonly logger = new Logger(BullQueueCounts.name);

  constructor(private readonly modules: ModulesContainer) {}

  read(_nowMs: number): Promise<QueueCounts[]> {
    throw new Error('not implemented');
  }
}
