// "Finish setting up" (P7 unit X-U06): the setup steps of the acting entity and whether each is done.
import { z } from 'zod';

export const SetupStepStatusSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  href: z.string().startsWith('/'),
  done: z.boolean(),
});
export type SetupStepStatus = z.infer<typeof SetupStepStatusSchema>;

export const SetupStatusDtoSchema = z.object({
  /** True when every step is done. The card is not shown then. */
  done: z.boolean(),
  /** In display order (ascending `order` of the step). */
  steps: z.array(SetupStepStatusSchema),
});
export type SetupStatusDto = z.infer<typeof SetupStatusDtoSchema>;
