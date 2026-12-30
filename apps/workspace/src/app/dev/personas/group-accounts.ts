export interface PickerAccount {
  id: string;
  label: string;
  login: string;
  action: string;
  role?: string;
  portalKind?: 'customer' | 'vendor';
}

export interface PersonaSection {
  id: 'founder' | 'commercial' | 'operations' | 'portals';
  title: string;
  accounts: PickerAccount[];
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

export function formatRoleLabel(account: Pick<PickerAccount, 'role' | 'portalKind'>): string {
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

function sectionFor(account: PickerAccount): PersonaSection['id'] {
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

const SECTION_META: ReadonlyArray<{ id: PersonaSection['id']; title: string }> = [
  { id: 'founder', title: 'Founder' },
  { id: 'operations', title: 'Leadership, finance & operations' },
  { id: 'commercial', title: 'Sales & marketing' },
  { id: 'portals', title: 'Customer & vendor portals' },
];

export function groupPickerAccounts(accounts: readonly PickerAccount[]): PersonaSection[] {
  const buckets: Record<PersonaSection['id'], PickerAccount[]> = {
    founder: [],
    operations: [],
    commercial: [],
    portals: [],
  };
  for (const account of accounts) {
    buckets[sectionFor(account)].push(account);
  }
  for (const list of Object.values(buckets)) {
    list.sort((a, b) => a.label.localeCompare(b.label));
  }
  return SECTION_META.map((meta) => ({
    ...meta,
    accounts: buckets[meta.id],
  })).filter((section) => section.accounts.length > 0);
}
