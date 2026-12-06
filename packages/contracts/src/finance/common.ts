// Shapes every Finance contract reuses (names/finance/api.md 5.0). Bodies are strict objects; DTOs are not.
import { z } from 'zod';

/** A body that only names the row version the caller saw. */
export const VersionBodySchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
});
export type VersionBody = z.infer<typeof VersionBodySchema>;

/** A body that names the row version and a reason (reject, reverse, reopen). */
export const ReasonVersionBodySchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().min(1).max(500),
});
export type ReasonVersionBody = z.infer<typeof ReasonVersionBodySchema>;

/** A second person confirms; the only eligible person must say why (names/finance/api.md A12). */
export const SecondPersonBodySchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
  soleEligibleReason: z.string().trim().min(1).max(500).optional(),
});
export type SecondPersonBody = z.infer<typeof SecondPersonBodySchema>;

export const PartyRefDtoSchema = z.object({
  id: z.guid(),
  name: z.string(),
});
export type PartyRefDto = z.infer<typeof PartyRefDtoSchema>;

export const UserRefDtoSchema = z.object({
  id: z.guid(),
  name: z.string(),
});
export type UserRefDto = z.infer<typeof UserRefDtoSchema>;

export const GlAccountRefDtoSchema = z.object({
  id: z.guid(),
  code: z.string(),
  name: z.string(),
});
export type GlAccountRefDto = z.infer<typeof GlAccountRefDtoSchema>;
