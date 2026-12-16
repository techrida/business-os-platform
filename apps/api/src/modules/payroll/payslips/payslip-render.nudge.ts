// Payslip render nudge (P7 unit F31): after a publish commits, ask the worker to render the published payslips now
// instead of on the next minute's sweep. One bulk add for all payslips of the publish; never throws.
import { BullModule, InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, Module } from '@nestjs/common';
import type { Queue } from 'bullmq';

import type { TxScope } from '../../../platform/db/tx';
import { nudgeWithin } from '../../../platform/queue/nudge-timeout';
import {
  PAYSLIP_RENDER_ONE_JOB,
  PAYSLIP_RENDER_QUEUE,
  payslipRenderJobId,
} from './payslip-render.constants';

@Injectable()
export class PayslipRenderNudge {
  private readonly log = new Logger(PayslipRenderNudge.name);

  constructor(@InjectQueue(PAYSLIP_RENDER_QUEUE) private readonly queue: Queue) {}

  /** After the commit; never throws. One bulk add for all payslips of one publish. */
  async nudgeMany(scope: TxScope, payslipIds: readonly string[]): Promise<void> {
    if (payslipIds.length === 0) return;
    await nudgeWithin(
      this.log,
      `payslip render nudge: ${payslipIds.length} payslips`,
      () =>
        this.queue.addBulk(
          payslipIds.map((payslipId) => ({
            name: PAYSLIP_RENDER_ONE_JOB,
            data: {
              tenantId: scope.tenantId,
              organizationId: scope.organizationId,
              payslipId,
            },
            opts: {
              jobId: payslipRenderJobId(payslipId),
              removeOnComplete: true,
              removeOnFail: true,
            },
          })),
        ),
      (error) =>
        this.log.warn(
          `payslip render nudge failed, the sweep will render them: ${error instanceof Error ? error.message : String(error)}`,
        ),
    );
  }
}

@Module({
  imports: [BullModule.registerQueue({ name: PAYSLIP_RENDER_QUEUE })],
  providers: [PayslipRenderNudge],
  exports: [PayslipRenderNudge],
})
export class PayslipRenderNudgeModule {}
