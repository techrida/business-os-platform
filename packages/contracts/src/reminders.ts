// Payment reminder rules (names/commercial/api.md section 3.9). C00 writes the settings shape; C25 adds the rest.
import { z } from 'zod';

/** One reminder step: days from the due date (negative = before it) and whether it also makes a call task. */
export const ReminderStepSchema = z.strictObject({
  offsetDays: z.number().int().min(-60).max(365),
  createTask: z.boolean(),
});
export type ReminderStep = z.infer<typeof ReminderStepSchema>;

/** The per-entity reminder rules stored under the settings key `receivables.reminders`. */
export const ReminderRulesSchema = z.strictObject({
  steps: z
    .array(ReminderStepSchema)
    .min(1)
    .max(8)
    .refine(
      (steps) => new Set(steps.map((step) => step.offsetDays)).size === steps.length,
      'each step needs its own day',
    ),
  sendHour: z.number().int().min(0).max(23),
  skipSaturday: z.boolean(),
});
export type ReminderRules = z.infer<typeof ReminderRulesSchema>;

export const DEFAULT_REMINDER_RULES: ReminderRules = {
  steps: [
    { offsetDays: -3, createTask: false },
    { offsetDays: 1, createTask: false },
    { offsetDays: 7, createTask: true },
    { offsetDays: 15, createTask: false },
    { offsetDays: 30, createTask: true },
  ],
  sendHour: 10,
  skipSaturday: true,
};

/** The step key of an offset: -3 gives 'before_3', 0 gives 'on_due', 7 gives 'after_7'. */
export function reminderStepKey(offsetDays: number): string {
  if (offsetDays === 0) return 'on_due';
  if (offsetDays < 0) return `before_${-offsetDays}`;
  return `after_${offsetDays}`;
}

export const INVOICE_REMINDER_STATES = ['sent', 'skipped'] as const;
export const InvoiceReminderStateSchema = z.enum(INVOICE_REMINDER_STATES);
export type InvoiceReminderState = z.infer<typeof InvoiceReminderStateSchema>;

export const INVOICE_REMINDER_SKIP_REASONS = [
  'settled',
  'on_hold',
  'promise_open',
  'proof_pending',
  'opted_out',
  'no_recipient',
  'superseded',
  'switched_off',
] as const;
export const InvoiceReminderSkipReasonSchema = z.enum(INVOICE_REMINDER_SKIP_REASONS);
export type InvoiceReminderSkipReason = z.infer<typeof InvoiceReminderSkipReasonSchema>;

/** POST /v1/receivables/invoices/:id/reminders. overrideReason is needed only while the invoice has an open hold. */
export const SendReminderBodySchema = z.strictObject({
  overrideReason: z.string().trim().min(1).max(1000).optional(),
});
export type SendReminderBody = z.infer<typeof SendReminderBodySchema>;

export const InvoiceReminderDtoSchema = z.strictObject({
  id: z.guid(),
  stepKey: z.string(),
  dueOn: z.iso.date(),
  state: InvoiceReminderStateSchema,
  skipReason: InvoiceReminderSkipReasonSchema.nullable(),
  recipients: z.array(z.strictObject({ name: z.string(), emailMasked: z.string() })),
  /** null = sent or decided by the job. */
  sentByName: z.string().nullable(),
  overrideReason: z.string().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
});
export type InvoiceReminderDto = z.infer<typeof InvoiceReminderDtoSchema>;

/** GET /v1/receivables/reminders/preview: the email with sample data, and whether the switch is on. */
export const ReminderPreviewSchema = z.strictObject({
  subject: z.string(),
  text: z.string(),
  switchOn: z.boolean(),
});
export type ReminderPreview = z.infer<typeof ReminderPreviewSchema>;
