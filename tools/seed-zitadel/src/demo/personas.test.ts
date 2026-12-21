import { ROLE_KEYS } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { DEMO_ORG_NAMES, DEV_PARTY_CODES } from '../bootstrap-prod.js';
import { DEV_VENDOR_PAN } from '../db-seed.js';
import {
  DEMO_PERSONA_KEYS,
  DEMO_STAFF_PERSONA_KEYS,
  EXTRA_VENDORS,
  PERSONAS,
  PROJECT_ROLES,
  personaOrgKey,
  personaUsername,
} from '../personas.js';
import { DEMO_PAYROLL_GRANTS } from './platform.js';
import {
  DEMO_API_CLIENT,
  DEMO_ORGS,
  DEMO_PERSONAS,
  DEMO_TENANT_ORGS,
  DEMO_VENDOR_PAN,
} from './personas.js';
import { SECOND_TENANT } from './second-tenant.js';

describe('demo people', () => {
  it('demo people carry the job-hint names of the design, never Dev or a realistic name', () => {
    expect(
      DEMO_PERSONAS.map(({ key, givenName, familyName }) => [key, givenName, familyName]),
    ).toEqual([
      ['hrhead', 'Holly', 'Day'],
      ['hrstaff', 'Rhea', 'Cruiter'],
      ['employee', 'Anita', 'Break'],
      ['employee2', 'Tim', 'Sheet'],
      ['linemanager', 'Manny', 'Jer'],
      ['pmo', 'Miles', 'Stone'],
      ['opshead', 'Opal', 'Rations'],
      ['warehouse2', 'Otto', 'Stock'],
      ['customer_admin2', 'Paige', 'Turner'],
      ['vendor3', 'Bill', 'Sender'],
      ['founder2', 'Max', 'Profit'],
    ]);
    expect(DEMO_PERSONAS.filter((p) => p.givenName === 'Dev')).toEqual([]);
  });

  it('each demo person has a project role and a valid org', () => {
    const byKey = new Map(DEMO_PERSONAS.map((p) => [p.key, p]));
    for (const person of DEMO_PERSONAS) {
      expect(PROJECT_ROLES, person.key).toContain(person.role);
    }
    expect(byKey.get('hrhead')?.role).toBe('hr');
    expect(byKey.get('hrstaff')?.role).toBe('hr');
    expect(byKey.get('customer_admin2')).toMatchObject({
      orgKind: 'customer',
      demoOrg: 'customer_admin2',
    });
    expect(byKey.get('vendor3')).toMatchObject({ orgKind: 'vendor', demoOrg: 'vendor3' });
    expect(byKey.get('founder2')).toMatchObject({ role: 'founder', demoOrg: 'founder2' });
    for (const person of DEMO_PERSONAS.filter(
      (p) => p.orgKind === 'staff' && p.key !== 'founder2',
    )) {
      expect(person.demoOrg, person.key).toBeUndefined();
    }
    const orgKeys: string[] = [
      ...DEMO_ORGS.map((o) => o.key),
      ...DEMO_TENANT_ORGS.map((o) => o.key),
    ];
    for (const person of DEMO_PERSONAS.filter((p) => p.demoOrg !== undefined)) {
      expect(orgKeys, person.key).toContain(person.demoOrg);
    }
    expect(personaOrgKey(byKey.get('vendor3')!)).toBe('vendor3');
  });

  it('demo keys and logins do not clash with the dev personas', () => {
    const devKeys = PERSONAS.map((p) => p.key);
    const demoKeys = DEMO_PERSONAS.map((p) => p.key);
    expect(demoKeys.filter((key) => devKeys.includes(key))).toEqual([]);
    expect(new Set(demoKeys).size).toBe(demoKeys.length);
    expect(personaUsername('hrhead')).toBe('hrhead@dev.bos.test');
    expect(personaUsername('founder2')).toBe(SECOND_TENANT.adminEmail);
  });

  it('production refuses every demo org and demo party', () => {
    const partyCodes: readonly string[] = DEV_PARTY_CODES;
    const orgNames: readonly string[] = DEMO_ORG_NAMES;
    for (const org of DEMO_ORGS) {
      expect(partyCodes, org.key).toContain(org.partyCode);
      expect(orgNames, org.key).toContain(org.orgName);
    }
    expect(DEMO_VENDOR_PAN).toMatch(/^\d{9}$/);
    expect(DEMO_VENDOR_PAN).not.toBe(DEV_VENDOR_PAN);
    for (const vendor of EXTRA_VENDORS) {
      expect(DEMO_VENDOR_PAN, vendor.key).not.toBe(vendor.pan);
    }
  });

  it('the payroll demo grants name only payroll keys at all', () => {
    const roleKeys: readonly string[] = ROLE_KEYS;
    for (const [role, grants] of Object.entries(DEMO_PAYROLL_GRANTS)) {
      expect(roleKeys, role).toContain(role);
      for (const [permission, scope] of Object.entries(grants)) {
        expect(permission, role).toMatch(/^payroll\./);
        expect(scope, `${role} ${permission}`).toBe('all');
      }
    }
    expect(DEMO_PAYROLL_GRANTS.finance).toHaveProperty(['payroll.run.prepare'], 'all');
    expect(DEMO_PAYROLL_GRANTS.hr).toHaveProperty(['payroll.payslip.publish'], 'all');
    for (const [role, grants] of Object.entries(DEMO_PAYROLL_GRANTS)) {
      const both = 'payroll.run.prepare' in grants && 'payroll.payslip.publish' in grants;
      expect(both, role).toBe(false);
    }
  });

  it('the demo key lists outside demo/ match the demo people', () => {
    expect(DEMO_PERSONA_KEYS).toEqual(DEMO_PERSONAS.map((p) => p.key));
    expect(DEMO_STAFF_PERSONA_KEYS).toEqual(
      DEMO_PERSONAS.filter((p) => p.orgKind === 'staff').map((p) => p.key),
    );
  });

  it('the demo API client is named like an API-created client', () => {
    expect(DEMO_API_CLIENT.username).toBe('bos-api-' + DEMO_API_CLIENT.id);
    expect(DEMO_API_CLIENT.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(DEMO_API_CLIENT.permissionKeys).toEqual(['crm.lead.write']);
    expect(DEMO_TENANT_ORGS).toEqual([{ key: 'founder2', orgName: 'Sideline Ventures Staff' }]);
  });
});
