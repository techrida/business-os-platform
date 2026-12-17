import type { z } from 'zod';

import { LeadIngestBodySchema } from '../crm.js';
import { PublicLeadCreatedDtoSchema } from './leads.js';

export interface PublicApiRoute {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  /** Full path, for example `/v1/public/leads`. Parameters are written `:id`, as in the Nest controller. */
  path: string;
  /** The permission key the API client must hold. */
  permission: string;
  summary: string;
  request: z.ZodType | null;
  response: z.ZodType;
  /** ISO date from which the route counts as deprecated; null = not deprecated. */
  deprecatedSince: string | null;
}

/** The version of the public API document. Additive changes raise the minor number (docs/api.md). */
export const PUBLIC_API_VERSION = '1.0.0';

/** A deprecated route keeps working at least this many days after its deprecatedSince date. */
export const PUBLIC_API_DEPRECATION_DAYS = 180;

/** Every route an API client may call, one row per @PublicApi() route. The OpenAPI document is built from it. */
export const PUBLIC_API_ROUTES: readonly PublicApiRoute[] = [
  {
    method: 'POST',
    path: '/v1/public/leads',
    permission: 'crm.lead.write',
    summary:
      "Create a website lead. Send an email or a phone number (at least one); a phone is an E.164 number such as +9779812345678. A repeat with the same externalRef answers created: false and the first lead's id.",
    request: LeadIngestBodySchema,
    response: PublicLeadCreatedDtoSchema,
    deprecatedSince: null,
  },
];
