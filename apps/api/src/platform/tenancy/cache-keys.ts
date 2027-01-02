// Every Valkey key prefix the apps write or read, and whether it is tenant-scoped.
// A unit that adds a Valkey key adds one row here in the same PR. A new key starts with `t:<tenantId>:`.
// A row that is not tenant-scoped says why no tenant can reach another tenant's value through it.

/** One Valkey key prefix. `<name>` marks a variable part. */
export const CACHE_KEY_INVENTORY: readonly {
  prefix: string;
  tenantScoped: boolean;
  why: string;
}[] = [
  {
    prefix: 't:<tenantId>:diag:consent:',
    tenantScoped: true,
    why: 'Short-lived authorization for a tenant and internal account, accessible to the API service only.',
  },
  {
    prefix: 'bos:diag:policy:',
    tenantScoped: false,
    why: 'Global surface activation limits indexed by deployment environment and application.',
  },
  {
    prefix: 'bos:diag:policy:disabled',
    tenantScoped: false,
    why: 'The emergency stop must disable every tenant and both web applications at once.',
  },
  {
    prefix: 'bos:diag:policy:optin:',
    tenantScoped: false,
    why: 'Account preference override by verified identity, read only on the server from a bound session.',
  },
  {
    prefix: 'bos:diag:nonce:',
    tenantScoped: false,
    why: 'Service-level replay protection keyed by verified producer and random batch nonce.',
  },
  {
    prefix: 'ws:diag:rl:',
    tenantScoped: false,
    why: 'Workspace admission counters for random tab ids, internal users and tenant ids, without event data.',
  },
  {
    prefix: 'pt:diag:rl:',
    tenantScoped: false,
    why: 'Portal admission counters for random tab ids, internal users and tenant ids, without event data.',
  },

  {
    prefix: 't:<tenantId>:alert:',
    tenantScoped: true,
    why: 'alert dedupe claim of one tenant (apps/api/src/platform/alerts/alerts.store.ts)',
  },
  {
    prefix: 't:<tenantId>:ops:size:',
    tenantScoped: true,
    why: 'daily file store size samples of one tenant (apps/api/src/platform/alerts/alerts.store.ts)',
  },
  {
    prefix: 't:<tenantId>:api-rl:',
    tenantScoped: true,
    why: 'per-minute and per-day request counts of one API client of one tenant (apps/api/src/platform/api-clients/request-limiter.ts)',
  },
  {
    prefix: 't:<tenantId>:upload-mb:',
    tenantScoped: true,
    why: 'megabytes uploaded today by one tenant (apps/api/src/platform/api-clients/request-limiter.ts)',
  },
  {
    prefix: 'bos:ops:alert-since:',
    tenantScoped: false,
    why: 'when a server condition was first seen; describes the server and holds no tenant data',
  },
  {
    prefix: 'bos:ops:backup-last-success:',
    tenantScoped: false,
    why: 'time of the last good backup of the whole server; holds no tenant data',
  },
  {
    prefix: 'bos:ops:restore-drill:last',
    tenantScoped: false,
    why: 'the last restore drill result of this server; holds no tenant data',
  },
  {
    prefix: 'postal-hook:',
    tenantScoped: false,
    why: 'replay claim of one signed Postal webhook body (sha256 of the bytes); holds no tenant data',
  },
  {
    prefix: 'bos:ops:size:database',
    tenantScoped: false,
    why: 'daily size samples of the whole database; describes the server and holds no tenant data',
  },
  {
    prefix: 'bos:valkey-instance',
    tenantScoped: false,
    why: 'random name of the Valkey server, compared by the apps at start-up; holds no tenant data',
  },
  {
    prefix: 'bos:sign-out:',
    tenantScoped: false,
    why: 'sign-out mark keyed by the identity provider user id, which is unique across all tenants',
  },
  {
    prefix: 'bos:sessions:',
    tenantScoped: false,
    why: 'session index keyed by the identity provider user id, which is unique across all tenants',
  },
  {
    prefix: 'bos:sess-revoked:',
    tenantScoped: false,
    why: 'single-session revocation marker keyed by the hash of its random session id',
  },
  {
    prefix: 'bos:mcp:oauth:',
    tenantScoped: false,
    why: 'MCP OAuth 2.1 dynamic client registrations, pending sign-in sessions, and one-time PKCE codes keyed by random ids before any tenant is known',
  },
  {
    prefix: 'dl:',
    tenantScoped: false,
    why: 'single-use claim of a signed download link, keyed by its random token id',
  },
  {
    prefix: 'bull:',
    tenantScoped: false,
    why: 'BullMQ queue keys (default prefix); a queue serves every tenant and each job names its tenant in its payload',
  },
  {
    prefix: 'ws:sess:',
    tenantScoped: false,
    why: 'workspace session keyed by a hash of its random session id; the value names its own tenant',
  },
  {
    prefix: 'ws:oidc:used:',
    tenantScoped: false,
    why: 'workspace sign-in used-state marker keyed by a random state value, before any tenant is known',
  },
  {
    prefix: 'ws:oidc:redeem:',
    tenantScoped: false,
    why: 'workspace sign-in state redemption keyed by a random state value, before any tenant is known',
  },
  {
    prefix: 'ws:memo-draft:',
    tenantScoped: false,
    why: 'memo working draft keyed by a hash of the identity provider org, the user and the memo; the org belongs to one tenant',
  },
  {
    prefix: 'ws:memo-draft-index:',
    tenantScoped: false,
    why: "list of one user's memo working drafts keyed by a hash of the identity provider org and the user; the org belongs to one tenant",
  },
  {
    prefix: 'pt:sess:',
    tenantScoped: false,
    why: 'portal session keyed by a hash of its random session id; the value names its own tenant',
  },
  {
    prefix: 'pt:oidc:used:',
    tenantScoped: false,
    why: 'portal sign-in used-state marker keyed by a random state value, before any tenant is known',
  },
  {
    prefix: 'pt:oidc:redeem:',
    tenantScoped: false,
    why: 'portal sign-in state redemption keyed by a random state value, before any tenant is known',
  },
];
