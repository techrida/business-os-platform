// Pure, DOM-free helpers for the dev menu widget. Kept separate so they run under plain node.

export type DevMenuState = { open: boolean; hidden: boolean };

export type WhoamiView =
  | { kind: 'ok'; rows: Array<[label: string, value: string]> }
  | { kind: 'signed-out' }
  | { kind: 'error'; message: string };

const ORG_KINDS = ['staff', 'customer', 'vendor'] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Reads persisted state. Tolerates null, invalid JSON and wrong types: those fall back to false. */
export function parseState(raw: string | null): DevMenuState {
  if (raw === null) return { open: false, hidden: false };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return { open: false, hidden: false };
    return { open: parsed['open'] === true, hidden: parsed['hidden'] === true };
  } catch {
    return { open: false, hidden: false };
  }
}

export function serializeState(state: DevMenuState): string {
  return JSON.stringify({ open: state.open, hidden: state.hidden });
}

/**
 * Turns a /dev/api/whoami JSON body into display rows. Validates the shape defensively and
 * copies only the known fields, so unexpected keys in the response never reach the DOM.
 * A `{ error }` body is the signed-out answer (HTTP 401); callers pass the body only for 200
 * and 401, and report other statuses themselves.
 */
export function formatWhoami(json: unknown): WhoamiView {
  if (!isRecord(json)) return { kind: 'error', message: 'Unexpected response' };

  if (typeof json['error'] === 'string' && !('userId' in json)) return { kind: 'signed-out' };

  const { userId, tenantId, organizationId, correlationId, orgKind, roles } = json;
  if (
    typeof userId !== 'string' ||
    typeof tenantId !== 'string' ||
    typeof organizationId !== 'string' ||
    typeof correlationId !== 'string' ||
    typeof orgKind !== 'string' ||
    !(ORG_KINDS as readonly string[]).includes(orgKind) ||
    !Array.isArray(roles) ||
    !roles.every((role): role is string => typeof role === 'string')
  ) {
    return { kind: 'error', message: 'Unexpected response' };
  }

  return {
    kind: 'ok',
    rows: [
      ['User', userId],
      ['Tenant', tenantId],
      ['Organisation', organizationId],
      ['Org kind', orgKind],
      ['Roles', roles.length > 0 ? roles.join(', ') : 'none'],
      ['Correlation ID', correlationId],
    ],
  };
}

export interface DevMenuAccount {
  id: string;
  label: string;
  login: string;
  action: string;
  role?: string;
  portalKind?: 'customer' | 'vendor';
}

export interface DevMenuAccountSection {
  id: 'founder' | 'operations' | 'commercial' | 'portals' | 'all';
  title: string;
  accounts: DevMenuAccount[];
}

const ROLE_LABELS: Readonly<Record<string, string>> = {
  founder: 'Founder',
  management: 'Management',
  finance: 'Finance',
  accountant: 'Accountant',
  sales: 'Sales',
  marketing: 'Marketing',
  procurement: 'Procurement',
  warehouse: 'Warehouse',
  operations_head: 'Operations head',
  operations_officer: 'Operations',
  pmo: 'PMO',
  hr: 'HR',
  customer_admin: 'Customer admin',
  customer_user: 'Customer',
  vendor_user: 'Vendor',
};

const COMMERCIAL_ROLES = new Set(['sales', 'marketing']);

export function formatDevMenuRole(account: Pick<DevMenuAccount, 'role' | 'portalKind'>): string {
  const known = account.role ? ROLE_LABELS[account.role] : undefined;
  if (known) return known;
  if (account.role) {
    return account.role
      .split('_')
      .map((part) => (part ? part[0]!.toUpperCase() + part.slice(1) : ''))
      .join(' ');
  }
  if (account.portalKind === 'customer') return 'Customer';
  if (account.portalKind === 'vendor') return 'Vendor';
  return 'Staff';
}

function devMenuSectionFor(account: DevMenuAccount): Exclude<DevMenuAccountSection['id'], 'all'> {
  if (account.role === 'founder' || account.login.toLowerCase().startsWith('founder@')) {
    return 'founder';
  }
  if (
    account.portalKind === 'customer' ||
    account.portalKind === 'vendor' ||
    account.role === 'customer_user' ||
    account.role === 'customer_admin' ||
    account.role === 'vendor_user'
  ) {
    return 'portals';
  }
  if (account.role && COMMERCIAL_ROLES.has(account.role)) {
    return 'commercial';
  }
  return 'operations';
}

const SECTION_META: ReadonlyArray<{
  id: Exclude<DevMenuAccountSection['id'], 'all'>;
  title: string;
}> = [
  { id: 'founder', title: 'Founder' },
  { id: 'operations', title: 'Leadership, finance & operations' },
  { id: 'commercial', title: 'Sales & marketing' },
  { id: 'portals', title: 'Customer & vendor portals' },
];

/**
 * Groups accounts by Founder, department, and portals when role/portal metadata is present.
 * Falls back to a single order-preserving list when minimal fixtures omit metadata.
 */
export function groupDevMenuAccounts(
  accounts: readonly DevMenuAccount[],
  query = '',
): DevMenuAccountSection[] {
  const q = query.trim().toLowerCase();
  const filtered = q
    ? accounts.filter((account) => {
        const roleLabel = formatDevMenuRole(account).toLowerCase();
        return (
          account.label.toLowerCase().includes(q) ||
          account.login.toLowerCase().includes(q) ||
          roleLabel.includes(q) ||
          (account.role ?? '').toLowerCase().includes(q)
        );
      })
    : [...accounts];

  const hasMetadata = accounts.some((a) => Boolean(a.role || a.portalKind));
  if (!hasMetadata) {
    return filtered.length > 0 ? [{ id: 'all', title: 'Accounts', accounts: filtered }] : [];
  }

  const buckets: Record<Exclude<DevMenuAccountSection['id'], 'all'>, DevMenuAccount[]> = {
    founder: [],
    operations: [],
    commercial: [],
    portals: [],
  };
  for (const account of filtered) {
    buckets[devMenuSectionFor(account)].push(account);
  }
  for (const list of Object.values(buckets)) {
    list.sort((a, b) => a.label.localeCompare(b.label));
  }
  return SECTION_META.map((meta) => ({
    ...meta,
    accounts: buckets[meta.id],
  })).filter((section) => section.accounts.length > 0);
}
