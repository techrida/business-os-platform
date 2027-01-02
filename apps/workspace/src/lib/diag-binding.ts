import 'server-only';

import { type MeResponse, TelemetryPreferenceSchema } from '@bos/contracts';

import { apiFetch, readBody } from './api';
import { getEnv } from './env';
import { type DiagnosticsBinding, type Session, setDiagBinding } from './session';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** How long a validated binding (and its API-written consent key) is trusted before revalidation. */
export const DIAG_BINDING_TTL_MS = 60_000;

export type DiagPrincipal = Pick<
  MeResponse,
  'userId' | 'tenantId' | 'organizationId' | 'orgKind' | 'partyId' | 'id'
>;

export interface DiagSessionIdentity {
  sub: string;
  orgKind: Session['orgKind'];
  partyId?: string;
}

export interface DiagBindingIds {
  tenantId: string;
  organizationId: string;
  userId: string;
}

/** Diagnostics is off unless this process is configured for structured/synthetic capture. */
export function diagnosticsEnabled(): boolean {
  try {
    return (getEnv().DIAG_ACTIVITY_MODE ?? 'off') !== 'off';
  } catch {
    return false;
  }
}

/**
 * Validates the API-resolved principal against the stored session identity before using it as a
 * binding: same ZITADEL subject, same org kind, same party for portal sessions, and real UUIDs.
 */
export function deriveDiagBindingIds(
  identity: DiagSessionIdentity,
  me: DiagPrincipal,
): DiagBindingIds | null {
  if (me.userId !== identity.sub) return null;
  if (me.orgKind !== identity.orgKind) return null;
  if (identity.partyId !== undefined && me.partyId !== identity.partyId) return null;
  if (typeof me.id !== 'string' || !GUID.test(me.id)) return null;
  if (!GUID.test(me.tenantId) || !GUID.test(me.organizationId)) return null;
  return {
    tenantId: me.tenantId,
    organizationId: me.organizationId,
    userId: me.id,
  };
}

/** Authenticated preference lookup; null when the API is unreachable or answers an unexpected body. */
export async function fetchTelemetryOptIn(
  session: Pick<Session, 'accessToken'>,
): Promise<boolean | null> {
  try {
    const res = await apiFetch(session, '/v1/me/telemetry', { method: 'GET' });
    const body = await readBody(res);
    if (!res.ok) return null;
    const parsed = TelemetryPreferenceSchema.safeParse(body);
    return parsed.success ? parsed.data.optIn : null;
  } catch {
    return null;
  }
}

/** A binding is refreshed only when missing, mismatched or past its short validation window. */
export function needsDiagBindingRefresh(
  session: Pick<Session, 'diagBinding'>,
  ids: DiagBindingIds,
  nowMs = Date.now(),
): boolean {
  const binding = session.diagBinding;
  if (!binding) return true;
  if (
    binding.tenantId !== ids.tenantId ||
    binding.organizationId !== ids.organizationId ||
    binding.userId !== ids.userId
  ) {
    return true;
  }
  return typeof binding.expiresAtMs !== 'number' || binding.expiresAtMs <= nowMs;
}

/**
 * Current-session bootstrap: revalidates the diagnostics binding against the validated server
 * principal and refreshes the API-held opt-in/consent state when the stored binding is missing,
 * switched or expired. Never slides the session or refreshes tokens; failures leave telemetry off.
 */
export async function ensureDiagBinding(session: Session, me: DiagPrincipal): Promise<void> {
  if (!diagnosticsEnabled()) return;
  const ids = deriveDiagBindingIds(session, me);
  if (ids === null) return;
  if (!needsDiagBindingRefresh(session, ids)) return;
  const optIn = await fetchTelemetryOptIn({ accessToken: session.accessToken });
  if (optIn === null) return;
  try {
    await setDiagBinding(
      { ...ids, optIn, expiresAtMs: Date.now() + DIAG_BINDING_TTL_MS },
      session.sub,
    );
  } catch {
    // Telemetry stays unavailable for this session; business flow is unaffected.
  }
}

/** Builds the initial binding for a freshly created session, validated against `/v1/me`. */
export async function readLoginDiagBinding(
  accessToken: string,
  identity: DiagSessionIdentity,
  me: DiagPrincipal,
): Promise<DiagnosticsBinding | undefined> {
  if (!diagnosticsEnabled()) return undefined;
  const ids = deriveDiagBindingIds(identity, me);
  if (ids === null) return undefined;
  const optIn = await fetchTelemetryOptIn({ accessToken });
  if (optIn === null) return undefined;
  return { ...ids, optIn, expiresAtMs: Date.now() + DIAG_BINDING_TTL_MS };
}
