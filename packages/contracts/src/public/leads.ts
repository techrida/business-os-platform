import { z } from 'zod';

/** The answer of POST /v1/public/leads. */
export const PublicLeadCreatedDtoSchema = z.object({
  /** The lead's id. */
  id: z.guid(),
  /** false when a lead with the same externalRef already existed; id is then that lead's id. */
  created: z.boolean(),
});
export type PublicLeadCreatedDto = z.infer<typeof PublicLeadCreatedDtoSchema>;
