// Commercial P7 permissions (C00, names/commercial/keys.md section 1; card A-23 option a; RESOLUTIONS-R3 R-64):
// the 15 keys, their catalogue labels and kinds, their permission groups and their default grants.
import {
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSIONS,
  ROLE_KEYS,
  type AccessScope,
  type Permission,
  type RoleKey,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  ACCESS_PERMISSION_GROUPS,
  PERMISSION_BY_KEY,
  isScopeAllowedForRole,
} from './access-catalogue';

const COMMERCIAL: ReadonlyArray<[key: Permission, label: string, kind: string]> = [
  ['comments.moderate', "Remove other people's comments", 'onOff'],
  ['reports.commercial.read', 'See sales reports', 'record'],
  ['reports.export', 'Export reports to CSV', 'onOff'],
  ['templates.manage', 'Manage document templates', 'onOff'],
  ['contract.read', 'See contracts', 'record'],
  ['contract.draft', 'Create and edit contracts', 'record'],
  ['contract.submit', 'Submit contracts for approval', 'record'],
  ['contract.send', 'Send contracts for signature', 'record'],
  ['contract.sign', 'Sign contracts for the company', 'onOff'],
  ['contract.terminate', 'End contracts early', 'onOff'],
  ['portal.contract.read', 'View company contracts in portal', 'portal'],
  ['portal.contract.sign', 'Sign company contracts in portal', 'portal'],
  ['project.billing_rates.manage', 'Manage project billing rates', 'onOff'],
  ['receivables.hold.manage', 'Put invoices on hold', 'onOff'],
  ['receivables.reminder.send', 'Send payment reminders', 'onOff'],
];
const KEYS: readonly Permission[] = COMMERCIAL.map(([key]) => key);

const GROUP_OF: Readonly<Record<string, string>> = {
  'contract.read': 'contracts',
  'contract.draft': 'contracts',
  'contract.submit': 'contracts',
  'contract.send': 'contracts',
  'contract.sign': 'contracts',
  'contract.terminate': 'contracts',
  'reports.commercial.read': 'reports',
  'reports.export': 'reports',
  'templates.manage': 'document_templates',
  'comments.moderate': 'comments',
  'portal.contract.read': 'portal',
  'portal.contract.sign': 'portal',
  'receivables.hold.manage': 'payments_receivables',
  'receivables.reminder.send': 'payments_receivables',
  'project.billing_rates.manage': 'projects',
};

/** The 34 non-Founder rows of migration 0340, as names/commercial/keys.md section 1 writes them. */
const NON_FOUNDER_GRANTS: ReadonlyArray<
  [role: RoleKey, permission: Permission, scope: AccessScope]
> = [
  ['management', 'comments.moderate', 'all'],
  ['management', 'reports.commercial.read', 'all'],
  ['management', 'reports.export', 'all'],
  ['management', 'contract.read', 'all'],
  ['management', 'contract.draft', 'all'],
  ['management', 'contract.submit', 'all'],
  ['management', 'contract.send', 'all'],
  ['management', 'contract.sign', 'all'],
  ['management', 'contract.terminate', 'all'],
  ['management', 'project.billing_rates.manage', 'all'],
  ['finance', 'reports.commercial.read', 'all'],
  ['finance', 'reports.export', 'all'],
  ['finance', 'contract.read', 'all'],
  ['finance', 'project.billing_rates.manage', 'all'],
  ['finance', 'receivables.hold.manage', 'all'],
  ['finance', 'receivables.reminder.send', 'all'],
  ['accountant', 'reports.commercial.read', 'all'],
  ['accountant', 'contract.read', 'all'],
  ['accountant', 'receivables.hold.manage', 'all'],
  ['accountant', 'receivables.reminder.send', 'all'],
  ['sales', 'reports.commercial.read', 'own'],
  ['sales', 'contract.read', 'own'],
  ['sales', 'contract.draft', 'own'],
  ['sales', 'contract.submit', 'own'],
  ['sales', 'contract.send', 'own'],
  ['marketing', 'reports.commercial.read', 'own'],
  ['pmo', 'contract.read', 'all'],
  ['pmo', 'contract.draft', 'all'],
  ['pmo', 'contract.submit', 'all'],
  ['pmo', 'contract.send', 'all'],
  ['operations_head', 'contract.read', 'all'],
  ['customer_user', 'portal.contract.read', 'customer_org'],
  ['customer_admin', 'portal.contract.read', 'customer_org'],
  ['customer_admin', 'portal.contract.sign', 'customer_org'],
];

describe('Commercial P7 permissions (C00)', () => {
  it('adds the 15 Commercial permissions, each catalogued once with its label and kind', () => {
    expect(COMMERCIAL).toHaveLength(15);
    for (const [key, label, kind] of COMMERCIAL) {
      expect(
        PERMISSIONS.filter((p) => p === key),
        key,
      ).toHaveLength(1);
      const info = PERMISSION_BY_KEY.get(key);
      expect(info?.label, key).toBe(label);
      expect(info?.kind, key).toBe(kind);
    }
  });

  it('puts each in exactly one group', () => {
    for (const key of KEYS) {
      const groups = ACCESS_PERMISSION_GROUPS.filter((g) => g.permissions.includes(key));
      expect(
        groups.map((g) => g.key),
        key,
      ).toEqual([GROUP_OF[key]]);
    }
    const labelOf = (key: string) => ACCESS_PERMISSION_GROUPS.find((g) => g.key === key)?.label;
    expect(labelOf('contracts')).toBe('Contracts');
    expect(labelOf('reports')).toBe('Reports');
    expect(labelOf('document_templates')).toBe('Document templates');
    expect(labelOf('comments')).toBe('Comments');
  });

  it('grants them to exactly the roles and scopes of the table', () => {
    const actual = ROLE_KEYS.filter((role) => role !== 'founder')
      .flatMap((role) =>
        KEYS.flatMap((key) => {
          const scope = DEFAULT_ROLE_PERMISSIONS[role][key];
          return scope === undefined ? [] : [`${role}:${key}:${scope}`];
        }),
      )
      .sort();
    expect(actual).toEqual(
      NON_FOUNDER_GRANTS.map(([role, key, scope]) => `${role}:${key}:${scope}`).sort(),
    );
    expect(DEFAULT_ROLE_PERMISSIONS.management['templates.manage']).toBeUndefined();
  });

  it('the Founder holds all 15 at Everything', () => {
    for (const key of KEYS) expect(DEFAULT_ROLE_PERMISSIONS.founder[key], key).toBe('all');
  });

  it('every default grant is a scope the catalogue offers that role', () => {
    for (const [role, key, scope] of NON_FOUNDER_GRANTS) {
      expect(isScopeAllowedForRole(role, key, scope), `${role} ${key} ${scope}`).toBe(true);
    }
  });
});
