// Startup check that this app reads sign-out marks from the Valkey the API writes them to (PROD-U40). The API reports
// the value of VALKEY_INSTANCE_KEY on its Valkey in its internal readiness answer (/health/ready, not routed by
// Caddy); this app reads the same key from its own session Valkey. Kept in step with apps/workspace/src/lib/valkey-instance.ts.

/** What the comparison found. `unknown` (a side could not be read) never stops anything. */
export type ValkeyInstanceCheck = 'same' | 'different' | 'unknown';

export interface CompareDeps {
  /** The value of VALKEY_INSTANCE_KEY on this app's session Valkey, or null when the key is absent. */
  readOwn: () => Promise<string | null>;
  /** GET of the API's /health/ready. */
  fetchApi: () => Promise<Response>;
}

/** The instance the API reported, from a 200 or a 503 answer (another dependency may be down), or null. */
async function apiInstance(response: Response): Promise<string | null> {
  if (response.status !== 200 && response.status !== 503) return null;
  const body = (await response.json()) as {
    info?: { valkey?: { instance?: unknown } };
    details?: { valkey?: { instance?: unknown } };
  };
  const instance = body.info?.valkey?.instance ?? body.details?.valkey?.instance;
  return typeof instance === 'string' && instance !== '' ? instance : null;
}

export async function compareValkeyInstance(deps: CompareDeps): Promise<ValkeyInstanceCheck> {
  let api: string | null;
  let own: string | null;
  try {
    // In order: readiness creates the value on a first boot or after a flush, so a read started before it could
    // find nothing on the very Valkey the API uses.
    api = await apiInstance(await deps.fetchApi());
    if (api === null) return 'unknown';
    own = await deps.readOwn();
  } catch {
    return 'unknown';
  }
  // The API wrote the key into its Valkey before answering: none here means this is another Valkey.
  return own === api ? 'same' : 'different';
}

export interface WatchDeps {
  compare: () => Promise<ValkeyInstanceCheck>;
  /** A production install (public URL not on localhost): a mismatch stops the server there. */
  production: boolean;
  exit: (code: number) => void;
  log: (level: 'warn' | 'error', line: string) => void;
  sleep: (ms: number) => Promise<void>;
}

// While a side cannot be read (the API may start later, or Valkey may be down) the wait doubles from 15 s up to
// 5 minutes, and the check never stops: a mismatch found an hour after start must still stop a production server.
const FIRST_WAIT_MS = 15_000;
const MAX_WAIT_MS = 300_000;
// About 8 minutes of unknowns before the one warning that the check has not run yet.
const WARN_AFTER = 6;

/**
 * Compares until both sides answer. A definite mismatch stops a production server (exit 1, so the container restarts
 * and stays unhealthy where the operator sees it); elsewhere it only warns. Never throws.
 */
export async function watchValkeyInstance(deps: WatchDeps): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    let result = await deps.compare().catch(() => 'unknown' as const);
    // A mismatch stops a server, so it must hold on a second, fresh comparison.
    if (result === 'different') result = await deps.compare().catch(() => 'unknown' as const);
    if (result === 'same') return;
    if (result === 'different') {
      deps.log(
        deps.production ? 'error' : 'warn',
        JSON.stringify({
          event: 'valkey.instance_mismatch',
          message:
            'VALKEY_URL is not the Valkey the API writes sign-out marks to: signing people out would not reach this app',
        }),
      );
      if (deps.production) deps.exit(1);
      return;
    }
    if (attempt === WARN_AFTER) {
      deps.log(
        'warn',
        JSON.stringify({
          event: 'valkey.instance_unchecked',
          message:
            'could not compare VALKEY_URL with the API yet (API or Valkey not answering); still trying',
        }),
      );
    }
    await deps.sleep(Math.min(FIRST_WAIT_MS * 2 ** (attempt - 1), MAX_WAIT_MS));
  }
}
