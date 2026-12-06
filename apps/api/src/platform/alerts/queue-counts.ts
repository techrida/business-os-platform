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
export async function readQueueCounts(queue: Queue, nowMs: number): Promise<QueueCounts> {
  const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed');
  const failedJobs = await queue.getJobs(['failed'], 0, FAILED_JOBS_READ - 1);
  // Never job.data or job.failedReason: they can hold record contents.
  const recentFailed = failedJobs
    .flatMap((job) => {
      const finishedOn = job.finishedOn;
      if (typeof finishedOn !== 'number') return [];
      if (nowMs - finishedOn > QUEUE_FAILED_WINDOW_SECONDS * 1000) return [];
      return [{ jobId: job.id ?? String(finishedOn), jobName: job.name, finishedAtMs: finishedOn }];
    })
    .sort((a, b) => b.finishedAtMs - a.finishedAtMs);
  return {
    queue: queue.name,
    waiting: counts['waiting'] ?? 0,
    active: counts['active'] ?? 0,
    delayed: counts['delayed'] ?? 0,
    failed: counts['failed'] ?? 0,
    recentFailed,
  };
}

/** Reads every BullMQ queue registered in this process. */
@Injectable()
export class BullQueueCounts implements QueueCountsSource {
  private readonly logger = new Logger(BullQueueCounts.name);

  constructor(private readonly modules: ModulesContainer) {}

  async read(nowMs: number): Promise<QueueCounts[]> {
    const discovery = new DiscoveryService(this.modules);
    const byName = new Map<string, Queue>();
    for (const wrapper of discovery.getProviders()) {
      const instance: unknown = wrapper.instance;
      if (instance instanceof Queue && !byName.has(instance.name))
        byName.set(instance.name, instance as Queue);
    }
    const result: QueueCounts[] = [];
    for (const name of [...byName.keys()].sort()) {
      const queue = byName.get(name);
      if (queue === undefined) continue;
      try {
        result.push(await readQueueCounts(queue, nowMs));
      } catch {
        this.logger.warn(`could not read queue ${name}`);
      }
    }
    return result;
  }
}
