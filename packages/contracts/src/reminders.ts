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
