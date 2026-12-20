// Local request/response shapes for the parties routes, beside the bodies and DTOs in @bos/contracts.
import {
  AddPartyRoleBodySchema,
  CreatePartyBodySchema,
  CreatePartyContactBodySchema,
  PartyActionSchema,
  PartyRoleSchema,
  UpdatePartyBodySchema,
  UpdatePartyContactBodySchema,
  limitOffset,
  multi,
  searchParam,
  type CreatePartyBody,
  type PartyDto,
} from '@bos/contracts';
import { z } from 'zod';

import { parseOr400 } from '../approvals/approvals.controller';

export { AddPartyRoleBodySchema };
export { CreatePartyContactBodySchema };
export { UpdatePartyBodySchema };
export { UpdatePartyContactBodySchema };

/** Injection token for a test clock; production falls back to the system time. */
export const PARTIES_CLOCK = Symbol('PARTIES_CLOCK');

/** The neutral party number's number-series key (PTY-<FY>-00001). */
export const PARTY_SERIES = 'PTY';

/**
 * GET /v1/parties?q&role&incomplete&limit&offset. `role` may repeat; `incomplete=true` lists parties missing a
 * core profile detail (contact, email, phone, address, or a valid domestic PAN/VAT).
 */
export const ListPartiesQuerySchema = z.strictObject({
  q: searchParam,
  role: multi(PartyRoleSchema),
  incomplete: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  ...limitOffset({ max: 100, fallback: 50 }),
});
export type ListPartiesQuery = z.infer<typeof ListPartiesQuerySchema>;

export interface PartyList {
  items: PartyDto[];
  total: number;
}

/** GET /v1/parties/:id/readiness?action=...; without `action` every action is returned. */
export const PartyReadinessQuerySchema = z.strictObject({
  action: PartyActionSchema.optional(),
});
export type PartyReadinessQuery = z.infer<typeof PartyReadinessQuerySchema>;

/** DELETE /v1/parties/:id/contacts/:contactId. */
export const RemovePartyContactBodySchema = z.strictObject({
  expectedVersion: z.number().int().min(1),
});
export type RemovePartyContactBody = z.infer<typeof RemovePartyContactBodySchema>;

/**
 * Parses CreatePartyBody and, when the raw body's contact left `country` out, derives it from the organization's
 * country (Q-3: contact_country defaults to the organization's country).
 */
export function parseCreatePartyBody(raw: unknown): CreatePartyBody {
  const parsed = parseOr400(CreatePartyBodySchema, raw);
  const rawObject =
    typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : undefined;
  const rawContact =
    rawObject !== undefined &&
    typeof rawObject['contact'] === 'object' &&
    rawObject['contact'] !== null
      ? (rawObject['contact'] as Record<string, unknown>)
      : undefined;
  if (rawContact !== undefined && !Object.hasOwn(rawContact, 'country')) {
    return { ...parsed, contact: { ...parsed.contact, country: parsed.country } };
  }
  return parsed;
}
