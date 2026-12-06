// Filled by units C18 (PortalListQuerySchema) and C16 (names/commercial/api.md sections 3.7 to 3.9).
import { z } from 'zod';

/** One page of a portal list: `page` from 1, `limit` 1 to 100 (C18 portal payments; C17 portal contracts). */
export const PortalListQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type PortalListQuery = z.infer<typeof PortalListQuerySchema>;
