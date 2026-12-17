// The demo people and their two portal orgs (P7, X-U08). Created only when BOS_DEMO_SEED=1; production never
// imports demo/.
import type { DemoOrgSpec, PersonaSpec } from '../personas.js';

export const DEMO_ORGS = [
  {
    key: 'customer_admin2',
    kind: 'customer',
    orgName: 'Bookish Traders Pvt Ltd',
    partyCode: 'CUST-BOOK',
  },
  { key: 'vendor3', kind: 'vendor', orgName: 'Nuts and Bolts Suppliers', partyCode: 'VEND-NUTS' },
] as const satisfies readonly DemoOrgSpec[];

/** A nine-digit Nepal PAN for Nuts and Bolts Suppliers, distinct from every PAN the dev seed uses. Fictional. */
export const DEMO_VENDOR_PAN = '456789123';

// Demo people get job-hint pun names, never realistic names (seed rule; demo/personas.test.ts keeps it).
export const DEMO_PERSONAS: readonly PersonaSpec[] = [
  { key: 'hrhead', givenName: 'Holly', familyName: 'Day', orgKind: 'staff', role: 'hr' },
  { key: 'hrstaff', givenName: 'Rhea', familyName: 'Cruiter', orgKind: 'staff', role: 'hr' },
  {
    key: 'employee',
    givenName: 'Anita',
    familyName: 'Break',
    orgKind: 'staff',
    role: 'operations_officer',
  },
  {
    key: 'employee2',
    givenName: 'Tim',
    familyName: 'Sheet',
    orgKind: 'staff',
    role: 'operations_officer',
  },
  {
    key: 'linemanager',
    givenName: 'Manny',
    familyName: 'Jer',
    orgKind: 'staff',
    role: 'operations_officer',
  },
  { key: 'pmo', givenName: 'Miles', familyName: 'Stone', orgKind: 'staff', role: 'pmo' },
  {
    key: 'opshead',
    givenName: 'Opal',
    familyName: 'Rations',
    orgKind: 'staff',
    role: 'operations_head',
  },
  {
    key: 'warehouse2',
    givenName: 'Otto',
    familyName: 'Stock',
    orgKind: 'staff',
    role: 'warehouse',
  },
  {
    key: 'customer_admin2',
    givenName: 'Paige',
    familyName: 'Turner',
    orgKind: 'customer',
    role: 'customer_admin',
    demoOrg: 'customer_admin2',
  },
  {
    key: 'vendor3',
    givenName: 'Bill',
    familyName: 'Sender',
    orgKind: 'vendor',
    role: 'vendor_user',
    demoOrg: 'vendor3',
  },
  {
    key: 'founder2',
    givenName: 'Max',
    familyName: 'Profit',
    orgKind: 'staff',
    role: 'founder',
    demoOrg: 'founder2',
  },
];

/** Staff orgs of other demo tenants (`staffOrgName(name)` of X-T10). Provisioning creates each; a persona with demoOrg = key signs in there. */
export const DEMO_TENANT_ORGS = [{ key: 'founder2', orgName: 'Sideline Ventures Staff' }] as const;

/** The demo API client: machine user name in the first tenant's staff org, and its app.api_clients row. */
export const DEMO_API_CLIENT = {
  id: '0d3e7c3a-4b5f-4c1e-9a2d-7f6b5c4d3e21',
  username: 'bos-api-0d3e7c3a-4b5f-4c1e-9a2d-7f6b5c4d3e21',
  name: 'Website lead form',
  description: 'Business OS API client (demo)',
  permissionKeys: ['crm.lead.write'],
} as const;
