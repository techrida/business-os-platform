import type { TxScope } from '../db/tx';

/** One API client as the tenancy interceptor needs it. */
export interface MachineClient {
  id: string;
  /** app.users.id of the machine user. */
  userId: string;
  organizationId: string;
  status: 'active' | 'revoked' | 'expired';
  permissionKeys: readonly string[];
  requestsPerMinute: number;
  requestsPerDay: number;
  expiresAt: Date | null;
}

export type RequestLimitResult = { allowed: true } | { allowed: false; retryAfter: number };

/**
 * The port the tenancy interceptor uses to find API clients without depending on the api-clients module
 * (pattern: UserDirectory). ApiClientsModule provides it with `useExisting: ApiClientsService`.
 */
export abstract class ApiClientDirectory {
  /** The client of this ZITADEL user in this tenant, whatever its status; null when the user is no API client. */
  abstract findByZitadelUserId(
    scope: TxScope,
    zitadelUserId: string,
  ): Promise<MachineClient | null>;
  /** Counts one request against the client's limits. */
  abstract hit(tenantId: string, client: MachineClient): Promise<RequestLimitResult>;
  /** Best effort, at most once a minute per client: sets last_used_at. Never throws. */
  abstract recordUse(scope: TxScope, apiClientId: string): void;
}
