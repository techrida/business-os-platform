// Payslip publication and "My payslips" (P7 unit F31). names/finance/api.md 5.15. No amount ever goes into the
// published event; the employee's list shows their own amounts only.
import { z } from 'zod';

import { limitOffset, searchParam } from '../list-query.js';
import { DecimalString } from '../money.js';
import { PayslipStatusSchema } from './runs.js';

const id = z.guid();
const ver = z.number().int().min(1);
const instant = z.iso.datetime({ offset: true });
const money = DecimalString;

export const PublishPayslipsBodySchema = z.strictObject({
  expectedVersion: ver,
  /** Also email each employee (the bell notice is always written). */
  notify: z.boolean(),
});
export type PublishPayslipsBody = z.infer<typeof PublishPayslipsBodySchema>;

export const UnpublishPayslipsBodySchema = z.strictObject({
  expectedVersion: ver,
  reason: z.string().trim().min(1).max(500),
  /** Only these payslips of the run; absent means every published payslip of the run. */
  payslipIds: z.array(id).min(1).max(500).optional(),
});
export type UnpublishPayslipsBody = z.infer<typeof UnpublishPayslipsBodySchema>;

export const PayslipListQuerySchema = z.strictObject({
  runId: id.optional(),
  fiscalPeriodId: id.optional(),
  status: PayslipStatusSchema.optional(),
  q: searchParam,
  ...limitOffset(),
});
export type PayslipListQuery = z.infer<typeof PayslipListQuerySchema>;

export const MyPayslipListQuerySchema = z.strictObject({ ...limitOffset() });
export type MyPayslipListQuery = z.infer<typeof MyPayslipListQuerySchema>;

export const MyPayslipDtoSchema = z.strictObject({
  id,
  periodName: z.string(),
  periodEnd: z.iso.date(),
  gross: money,
  deductions: money,
  net: money,
  publishedAt: instant,
  documentReady: z.boolean(),
  paid: z.boolean(),
});
export type MyPayslipDto = z.infer<typeof MyPayslipDtoSchema>;

/** Payload of the domain event `payslip.published` (names/finance/keys.md:477). No amount, no employee id. */
export const PayslipPublishedPayloadSchema = z.strictObject({
  payslipId: id,
  periodName: z.string(),
});
export type PayslipPublishedPayload = z.infer<typeof PayslipPublishedPayloadSchema>;
