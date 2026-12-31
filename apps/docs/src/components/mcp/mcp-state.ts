export interface SearchParamsLike {
  get(name: string): string | null;
}

export interface McpCallbackParams {
  code: string | null;
  state: string | null;
  error: string | null;
  errorDescription: string | null;
}

export interface McpErrorParams {
  reason: string | null;
  code: string | null;
}

export interface McpErrorCopy {
  title: string;
  description: string;
  reference: string | null;
}

export interface McpConsentPrompt {
  clientName: string;
  redirectOrigin: string;
}

export type CompleteResponse =
  | { mode: 'client_callback'; redirectTo: string }
  | { mode: 'browser_only' }
  | { mode: 'consent_required'; consent: McpConsentPrompt };

function cleanParam(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function readCallbackParams(params: SearchParamsLike): McpCallbackParams {
  return {
    code: cleanParam(params.get('code')),
    state: cleanParam(params.get('state')),
    error: cleanParam(params.get('error')),
    errorDescription: cleanParam(params.get('error_description')),
  };
}

export function readErrorParams(params: SearchParamsLike): McpErrorParams {
  return {
    reason: cleanParam(params.get('reason')) ?? cleanParam(params.get('error')),
    code: cleanParam(params.get('code')),
  };
}

export function sanitizeReferenceValue(value: string | null | undefined): string | null {
  const cleaned = value?.replace(/[^a-zA-Z0-9_.:-]/g, '').slice(0, 64);
  return cleaned ? cleaned : null;
}

export function truncatePlainText(
  value: string | null | undefined,
  maxLength = 280,
): string | null {
  if (!value) return null;
  // Strip control characters (including line breaks) and collapse whitespace for one clean paragraph.
  const withoutControls = Array.from(value, (char) => {
    const code = char.charCodeAt(0);
    return code < 32 || code === 127 ? ' ' : char;
  }).join('');
  const cleaned = withoutControls.replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxLength - 1)).trimEnd()}...`;
}

export function isSafeRedirectTarget(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const url = new URL(trimmed);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

export function parseCompleteResponse(data: unknown): CompleteResponse | null {
  if (!data || typeof data !== 'object') return null;
  const record = data as Record<string, unknown>;
  if (record.mode === 'browser_only') return { mode: 'browser_only' };
  if (record.mode === 'consent_required' && record.consent && typeof record.consent === 'object') {
    const consent = record.consent as Record<string, unknown>;
    const clientName = typeof consent.clientName === 'string' ? consent.clientName.trim() : '';
    const redirectOrigin =
      typeof consent.redirectOrigin === 'string' ? consent.redirectOrigin.trim() : '';
    if (clientName && clientName.length <= 200 && isSafeRedirectTarget(redirectOrigin)) {
      return { mode: 'consent_required', consent: { clientName, redirectOrigin } };
    }
  }
  if (
    record.mode === 'client_callback' &&
    typeof record.redirectTo === 'string' &&
    isSafeRedirectTarget(record.redirectTo)
  ) {
    return { mode: 'client_callback', redirectTo: record.redirectTo.trim() };
  }
  return null;
}

const ERROR_COPY: Record<string, { title: string; description: string }> = {
  access_denied: {
    title: 'Sign-in was cancelled or denied',
    description:
      'Business OS did not approve the authorization request. Return to your AI client or the MCP setup page to try again.',
  },
  denied: {
    title: 'Sign-in was cancelled or denied',
    description:
      'Business OS did not approve the authorization request. Return to your AI client or the MCP setup page to try again.',
  },
  expired: {
    title: 'Sign-in session expired',
    description:
      'This sign-in session is no longer valid. Start the connection again from your AI client or the MCP setup page.',
  },
  session_expired: {
    title: 'Sign-in session expired',
    description:
      'This sign-in session is no longer valid. Start the connection again from your AI client or the MCP setup page.',
  },
  invalid_state: {
    title: 'Sign-in session could not be verified',
    description:
      'The security state did not match an active sign-in session. Return to the setup page and try connecting again.',
  },
  state_mismatch: {
    title: 'Sign-in session could not be verified',
    description:
      'The security state did not match an active sign-in session. Return to the setup page and try connecting again.',
  },
  invalid_callback: {
    title: 'Sign-in response was incomplete',
    description:
      'The browser returned without a complete authorization response. Start the connection again from your AI client.',
  },
  missing_code: {
    title: 'Sign-in response was incomplete',
    description:
      'No authorization code was returned. Start the connection again from your AI client.',
  },
  completion_failed: {
    title: "We couldn't complete sign-in",
    description:
      'Business OS could not finish exchanging the sign-in response. Return to the setup page and try again.',
  },
  invalid_request: {
    title: 'Authorization request was rejected',
    description:
      'The authorization request was missing required OAuth 2.1 parameters or was not recognised. Start the connection again from your AI client.',
  },
  invalid_client: {
    title: 'AI client registration was not recognised',
    description:
      'The AI client is not registered with Business OS or its registration expired. Try connecting again so your client can register automatically.',
  },
  invalid_grant: {
    title: 'Authorization code was invalid or expired',
    description:
      'The authorization code was already used or is no longer valid. Start the connection again from your AI client.',
  },
  network_error: {
    title: 'Connection error',
    description:
      "We couldn't reach Business OS to finish sign-in. Check your connection and try again.",
  },
  invalid_redirect: {
    title: 'Return address was not safe to open',
    description:
      'The AI client callback address could not be verified. Start the connection again from your AI client.',
  },
};

export function getMcpErrorCopy(params: McpErrorParams): McpErrorCopy {
  const reasonKey = params.reason?.toLowerCase() ?? '';
  const mapped = reasonKey ? ERROR_COPY[reasonKey] : undefined;
  const fallback = {
    title: "Couldn't connect to Business OS",
    description:
      'Something went wrong while connecting your AI client to Business OS. Return to the setup page to try again.',
  };
  const chosen = mapped ?? fallback;
  const safeReason = sanitizeReferenceValue(params.reason);
  const safeCode = sanitizeReferenceValue(params.code);

  let reference: string | null = null;
  if (safeReason && safeCode) reference = `reason=${safeReason}, code=${safeCode}`;
  else if (safeReason) reference = `reason=${safeReason}`;
  else if (safeCode) reference = `code=${safeCode}`;

  return { title: chosen.title, description: chosen.description, reference };
}
