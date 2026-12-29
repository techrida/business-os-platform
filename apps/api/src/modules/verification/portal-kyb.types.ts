import { PortalKybDocTypeSchema } from '@bos/contracts';
import { z } from 'zod';

export const PortalKybUploadQuerySchema = z.strictObject({
  docType: PortalKybDocTypeSchema,
});
export type PortalKybUploadQuery = z.infer<typeof PortalKybUploadQuerySchema>;
