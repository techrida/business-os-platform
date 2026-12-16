// Payslip render queue (P7 unit F31). Bullmq refuses `:` in a job id; ids use `-`.
import { z } from 'zod';

export const PAYSLIP_RENDER_QUEUE = 'payslip.render';
export const PAYSLIP_RENDER_ONE_JOB = 'payslip.render.one';
export const PAYSLIP_RENDER_SWEEP_JOB = 'payslip.render.sweep';
export const PAYSLIP_RENDER_SWEEP_EVERY_MS = 60_000;
/** A document whose newest version is still not clean after this long is treated as lost and rendered again. */
export const PAYSLIP_RENDER_STUCK_AFTER_MS = 10 * 60_000;

/** What `payslip.render.one` carries (X-T01: every job names its tenant and entity). */
export const PayslipRenderOneJobSchema = z.strictObject({
  tenantId: z.guid(),
  organizationId: z.guid(),
  payslipId: z.guid(),
});
export type PayslipRenderOneJob = z.infer<typeof PayslipRenderOneJobSchema>;

export const payslipRenderJobId = (payslipId: string): string =>
  `${PAYSLIP_RENDER_ONE_JOB}-${payslipId}`;
