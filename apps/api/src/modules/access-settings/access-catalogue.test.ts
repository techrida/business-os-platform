// Pure unit tests for the Access Settings catalogue and plain-language summaries:
// covers every PERMISSIONS key (126 up to P5, then the P7 blocks), all 14 ROLE_KEYS, all 9 areas, scope filtering rules (R2, R3),
// default-grant validity, and Spec section 9 plain-language vocabulary rules.
import {
  ACCESS_SETTING_AREA_KEYS,
  DEFAULT_ROLE_PERMISSION_LEVELS,
  DEFAULT_ROLE_PERMISSIONS,
  LEVEL_RULE_AREAS,
  PERMISSIONS,
  ROLE_KEYS,
  WorkflowWriteSpecSchema,
  changeRequestApprovalFacts,
  type AccessAssignmentRule,
  type AccessGrantRow,
  type AccessLevelRule,
  type LevelRuleArea,
  type Permission,
} from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import {
  ACCESS_AREA_CATALOGUE,
  ACCESS_CONFLICTS,
  ADMIN_CONFIRM_PERMISSIONS,
  ACCESS_PERMISSION_CATALOGUE,
  ACCESS_PERMISSION_GROUPS,
  ACCESS_ROLE_CATALOGUE,
  CHANGE_REQUEST_WORKFLOW_SPEC,
  DEFAULT_LEVEL_RULES,
  P5_WORKFLOW_SEEDS,
  P5_WORKFLOWS_PENDING,
  PERMISSION_BY_KEY,
  PROJECT_BUDGET_WORKFLOW_SPEC,
  PROJECT_CANCELLATION_WORKFLOW_SPEC,
  TIMESHEET_ENTRY_WORKFLOW_SPEC,
  UAT_WAIVER_WORKFLOW_SPEC,
  defaultScopeFor,
  impliedLevelRows,
  isScopeAllowedForRole,
  levelRulePermissions,
  levelSwitchWidens,
  reachLabel,
} from './access-catalogue';
import { buildAreaSummaries, buildAssignmentSummaries } from './access-summaries';

const FORBIDDEN_WORDS = /\b(scopes?|grants?|rbac|seeded|permission key)\b/i;

function defaultGrants(): AccessGrantRow[] {
  const rows: AccessGrantRow[] = [];
  for (const role of ROLE_KEYS) {
    for (const permission of PERMISSIONS) {
      const def = defaultScopeFor(role, permission);
      rows.push({ role, permission, scope: def, defaultScope: def, isDefault: true });
    }
  }
  return rows;
}

function defaultLevelRules(): AccessLevelRule[] {
  return ACCESS_SETTING_AREA_KEYS.map((area) => ({
    area,
    ...DEFAULT_LEVEL_RULES[area],
    defaults: { ...DEFAULT_LEVEL_RULES[area] },
  }));
}

describe('access-catalogue completeness', () => {
  it('lists every role in ROLE_KEYS once, locking only founder', () => {
    expect(ACCESS_ROLE_CATALOGUE.map((r) => r.key).sort()).toEqual([...ROLE_KEYS].sort());
    expect(ACCESS_ROLE_CATALOGUE.filter((r) => r.locked).map((r) => r.key)).toEqual(['founder']);
  });

  it('lists every permission in PERMISSIONS once in the catalogue and once across groups', () => {
    const catalogueKeys = ACCESS_PERMISSION_CATALOGUE.map((p) => p.key);
    expect(catalogueKeys).toHaveLength(PERMISSIONS.length);
    expect([...catalogueKeys].sort()).toEqual([...PERMISSIONS].sort());

    const groupKeys = ACCESS_PERMISSION_GROUPS.flatMap((g) => g.permissions);
    expect(groupKeys).toHaveLength(PERMISSIONS.length);
    expect([...groupKeys].sort()).toEqual([...PERMISSIONS].sort());
  });

  it('covers all 9 areas with exact department and assignment flags (spec 3.1, R2, R3)', () => {
    expect(ACCESS_AREA_CATALOGUE.map((a) => a.key)).toEqual([...ACCESS_SETTING_AREA_KEYS]);
    expect(ACCESS_AREA_CATALOGUE.filter((a) => a.hasAssignment).map((a) => a.key)).toEqual([
      'leads',
      'opportunities',
    ]);
    expect(ACCESS_AREA_CATALOGUE.find((a) => a.key === 'quotations')?.followsArea).toBe(
      'opportunities',
    );
    expect(ACCESS_AREA_CATALOGUE.filter((a) => a.supportsDepartment).map((a) => a.key)).toEqual([
      'leads',
      'opportunities',
      'quotations',
      'procurement',
    ]);
  });

  it('offers the assigned scope only on crm.lead.read and crm.opportunity.read (spec 3.2)', () => {
    const withAssigned = ACCESS_PERMISSION_CATALOGUE.filter(
      (p) => p.scopesFor.staff.includes('assigned') || p.scopesFor.portal.includes('assigned'),
    ).map((p) => p.key);
    expect(withAssigned).toEqual(['crm.lead.read', 'crm.opportunity.read']);
  });

  it('never offers staff scopes to portal roles or portal scopes to staff roles', () => {
    for (const perm of ACCESS_PERMISSION_CATALOGUE) {
      if (perm.kind === 'portal') {
        expect(perm.scopesFor.staff).toEqual([]);
        expect(perm.scopesFor.portal).toEqual(['customer_org']);
      } else {
        // A portal user may hold only their own picture (PROD-U45); no other staff permission is offered to them.
        expect(perm.scopesFor.portal).toEqual(perm.key === 'profile.avatar.write' ? ['own'] : []);
        expect(perm.scopesFor.staff).not.toContain('customer_org');
      }
    }
  });

  it('permits every default grant in DEFAULT_ROLE_PERMISSIONS under isScopeAllowedForRole', () => {
    for (const role of ROLE_KEYS) {
      const grants = DEFAULT_ROLE_PERMISSIONS[role];
      for (const [permission, scope] of Object.entries(grants)) {
        expect(
          isScopeAllowedForRole(role, permission as (typeof PERMISSIONS)[number], scope ?? null),
          `${role} ${permission} ${String(scope)}`,
        ).toBe(true);
      }
    }
  });

  it('keeps user-facing catalogue strings free of internal vocabulary (spec 9)', () => {
    const texts: string[] = [
      ...ACCESS_ROLE_CATALOGUE.flatMap((r) => [r.label, r.description]),
      ...ACCESS_AREA_CATALOGUE.map((a) => a.label),
      ...ACCESS_PERMISSION_GROUPS.map((g) => g.label),
      ...ACCESS_PERMISSION_CATALOGUE.flatMap((p) => (p.risk ? [p.label, p.risk] : [p.label])),
      ...ACCESS_CONFLICTS.map((c) => c.message),
      reachLabel(null, 'record'),
      reachLabel(null, 'onOff'),
      reachLabel('assigned', 'record'),
      reachLabel('own', 'record'),
      reachLabel('department', 'record'),
      reachLabel('customer_org', 'portal'),
      reachLabel('all', 'record'),
      reachLabel('all', 'onOff'),
    ];
    for (const text of texts) {
      expect(text, `forbidden word in "${text}"`).not.toMatch(FORBIDDEN_WORDS);
    }
  });
});

describe('department-reach switches agree with the contracts', () => {
  const areas: readonly LevelRuleArea[] = LEVEL_RULE_AREAS;

  it('takes see permissions, department support and default switches from LEVEL_RULE_AREAS', () => {
    expect(
      ACCESS_AREA_CATALOGUE.map((a) => [a.key, a.seePermission, a.supportsDepartment]),
    ).toEqual(areas.map((a) => [a.key, a.seePermission, a.supportsDepartment]));
    expect(DEFAULT_LEVEL_RULES).toEqual(
      Object.fromEntries(
        areas.map((a) => [
          a.key,
          {
            managersSeeDepartment: a.managersSeeDepartment,
            headsSeeDepartment: a.headsSeeDepartment,
          },
        ]),
      ),
    );
  });

  it('pairs only the leads and opportunities edit permissions with their switch', () => {
    expect(levelRulePermissions('leads')).toEqual(['crm.lead.read', 'crm.lead.write']);
    expect(levelRulePermissions('opportunities')).toEqual([
      'crm.opportunity.read',
      'crm.opportunity.write',
    ]);
    expect(levelRulePermissions('quotations')).toEqual(['quotation.read']);
    expect(levelRulePermissions('procurement')).toEqual(['procurement.pr.read']);
    expect(levelRulePermissions('invoices')).toEqual([]);
  });

  it('implies exactly DEFAULT_ROLE_PERMISSION_LEVELS from the default grants and switches', () => {
    const grantMap = new Map(
      defaultGrants().map((g) => [`${g.role}:${g.permission}`, g.scope] as const),
    );
    const implied = impliedLevelRows(grantMap, defaultLevelRules())
      .map((r) => `${r.role} ${r.permission} ${r.minLevel} department`)
      .sort();
    const expected = ROLE_KEYS.flatMap((role) =>
      DEFAULT_ROLE_PERMISSION_LEVELS[role].map(
        (r) => `${role} ${r.permission} ${r.minLevel} ${r.scope}`,
      ),
    ).sort();
    expect(implied).toEqual(expected);
    // The intake roles start leads for Sales but never edit them, so no switch widens their write.
    expect(implied).not.toContain('finance crm.lead.write manager department');
    expect(implied).toContain('sales crm.lead.write manager department');
  });
});

describe('reopen and company settings permissions (K2, K3)', () => {
  it('lists each reopen after its write in the leads and opportunities areas and groups', () => {
    const area = (key: string) => ACCESS_AREA_CATALOGUE.find((a) => a.key === key)!;
    expect(area('leads').actionPermissions).toEqual(['crm.lead.write', 'crm.lead.reopen']);
    expect(area('opportunities').actionPermissions).toEqual([
      'crm.opportunity.write',
      'crm.opportunity.reopen',
    ]);
    const group = (key: string) => ACCESS_PERMISSION_GROUPS.find((g) => g.key === key)!;
    expect(group('leads').permissions).toContain('crm.lead.reopen');
    expect(group('opportunities').permissions).toContain('crm.opportunity.reopen');
  });

  it('says in the label Check a person shows that reopening also needs a manager or head', () => {
    for (const key of ['crm.lead.reopen', 'crm.opportunity.reopen'] as const) {
      const info = PERMISSION_BY_KEY.get(key)!;
      expect(info.kind).toBe('record');
      expect(info.label).toMatch(/^Reopen lost /);
      expect(info.label).toContain('managers and heads only');
      expect(info.risk).toContain('managers, heads, and Founders');
      expect(info.scopesFor.staff).toEqual(['own', 'department', 'all']);
      expect(isScopeAllowedForRole('sales', key, 'department')).toBe(true);
      expect(isScopeAllowedForRole('founder', key, 'department')).toBe(false);
    }
  });

  it('keeps reopen out of the department switches, so no level row widens it', () => {
    for (const area of ['leads', 'opportunities'] as const) {
      expect(levelRulePermissions(area).some((p) => p.endsWith('.reopen'))).toBe(false);
    }
    expect(levelSwitchWidens('sales', 'crm.lead.reopen', 'own')).toBe(false);
    expect(levelSwitchWidens('sales', 'crm.opportunity.reopen', 'own')).toBe(false);
  });

  it('lists both settings writes under Administration as switches that ask to confirm', () => {
    const admin = ACCESS_PERMISSION_GROUPS.find((g) => g.key === 'administration')!;
    for (const key of ['settings.finance.write', 'settings.fx_rate.write'] as const) {
      expect(admin.permissions).toContain(key);
      const info = PERMISSION_BY_KEY.get(key)!;
      expect(info.kind).toBe('onOff');
      expect(info.scopesFor.staff).toEqual(['all']);
      expect(ADMIN_CONFIRM_PERMISSIONS.has(key)).toBe(true);
    }
    expect(PERMISSION_BY_KEY.get('settings.fx_rate.write')?.label).toBe('Change exchange rates');
    expect(PERMISSION_BY_KEY.get('settings.finance.write')?.label).toBe(
      'Change tax, numbering, and terms settings',
    );
  });

  it('defaults the settings writes to Finance and the Accountant at Everything', () => {
    expect(defaultScopeFor('finance', 'settings.fx_rate.write')).toBe('all');
    expect(defaultScopeFor('finance', 'settings.finance.write')).toBe('all');
    expect(defaultScopeFor('accountant', 'settings.finance.write')).toBe('all');
    expect(defaultScopeFor('accountant', 'settings.fx_rate.write')).toBeNull();
    expect(defaultScopeFor('sales', 'settings.finance.write')).toBeNull();
    expect(defaultScopeFor('finance', 'admin.settings.write')).toBeNull();
  });
});

describe('access-summaries', () => {
  it('renders plain-language summaries for every area and reflects live edits (D29)', () => {
    const grants = defaultGrants();
    const levels = defaultLevelRules();
    const before = buildAreaSummaries(grants, levels);

    for (const area of ACCESS_SETTING_AREA_KEYS) {
      expect(before[area].length).toBeGreaterThan(0);
      for (const sentence of before[area]) {
        expect(sentence).not.toMatch(FORBIDDEN_WORDS);
      }
    }
    expect(before.leads.join(' ')).toContain(
      'Founders, Management, Finance, and Accountant see all leads. Sales, Marketing, and PMO see their own leads.',
    );
    expect(before.leads.join(' ')).toContain('Their managers and heads see their department.');

    // A head with no head row keeps the manager row at run time, so the manager switch alone still
    // reaches heads and the summary says so.
    const managersOnly = defaultLevelRules().map((rule) =>
      rule.area === 'leads' ? { ...rule, headsSeeDepartment: false } : rule,
    );
    expect(buildAreaSummaries(grants, managersOnly).leads.join(' ')).toContain(
      'Their managers and heads see their department.',
    );
    const headsOnly = defaultLevelRules().map((rule) =>
      rule.area === 'leads' ? { ...rule, managersSeeDepartment: false } : rule,
    );
    expect(buildAreaSummaries(grants, headsOnly).leads.join(' ')).toContain(
      'Their heads see their department.',
    );

    // Editing live grants changes the summary immediately (proving it does not read hardcoded defaults).
    const salesLead = grants.find((g) => g.role === 'sales' && g.permission === 'crm.lead.read')!;
    salesLead.scope = 'all';
    const after = buildAreaSummaries(grants, levels);
    expect(after.leads[0]).toContain('Sales');
    expect(PERMISSION_BY_KEY.get('crm.lead.read')?.kind).toBe('record');
  });

  it('renders plain-language assignment summaries including R3 and R5 wording', () => {
    const rules: AccessAssignmentRule[] = [
      {
        area: 'leads',
        staff: 'self_only',
        managers: 'self_and_staff',
        handOvers: [
          {
            fromDepartmentId: '00000000-0000-4000-8000-000000000010',
            toDepartmentId: '00000000-0000-4000-8000-000000000020',
            fromDepartmentName: 'Marketing',
            toDepartmentName: 'Sales',
          },
        ],
        defaults: { staff: 'self_and_peers', managers: 'any_at_or_below', handOvers: [] },
      },
      {
        area: 'opportunities',
        staff: 'self_and_peers',
        managers: 'any_at_or_below',
        handOvers: [],
        defaults: { staff: 'self_and_peers', managers: 'any_at_or_below', handOvers: [] },
      },
    ];
    const summaries = buildAssignmentSummaries(rules);
    expect(summaries.leads).toContain('Staff can assign only to themselves.');
    expect(summaries.leads).toContain(
      'Managers and heads can assign only to themselves and people below their level.',
    );
    expect(summaries.leads).toContain('Marketing to Sales');
    expect(summaries.quotations).toBe('Quotations follow their opportunity.');
    for (const sentence of Object.values(summaries)) {
      expect(sentence).not.toMatch(FORBIDDEN_WORDS);
    }
  });
});

// P5 (US-204 to US-219): the 46 permissions, the customer admin role, and the approval workflows 0224 seeds.
/** P5 is the block from `project.handover.read` to `portal.users.manage`; P7 lanes append their blocks after it. */
const P5_PERMISSIONS = PERMISSIONS.slice(
  PERMISSIONS.indexOf('project.handover.read'),
  PERMISSIONS.indexOf('portal.users.manage') + 1,
);

describe('P5 access catalogue', () => {
  it('adds exactly 46 permissions after the first 80, each catalogued and grouped once', () => {
    expect(P5_PERMISSIONS).toHaveLength(46);
    expect(PERMISSIONS.indexOf('project.handover.read')).toBe(80);
    for (const permission of P5_PERMISSIONS) {
      expect(PERMISSION_BY_KEY.has(permission), permission).toBe(true);
      expect(
        ACCESS_PERMISSION_GROUPS.filter((g) => g.permissions.includes(permission)),
        permission,
      ).toHaveLength(1);
    }
  });

  it('lists the customer admin as a portal role, unlocked', () => {
    const entry = ACCESS_ROLE_CATALOGUE.find((r) => r.key === 'customer_admin');
    expect(entry).toMatchObject({ kind: 'portal', locked: false });
  });

  it('gives the customer admin everything a customer user holds, plus the three admin portal actions', () => {
    const user = DEFAULT_ROLE_PERMISSIONS.customer_user;
    const admin = DEFAULT_ROLE_PERMISSIONS.customer_admin;
    expect(admin).toMatchObject(user);
    const extra = Object.keys(admin).filter(
      (p) => !(p in user) && (P5_PERMISSIONS as readonly string[]).includes(p),
    );
    expect(extra.sort()).toEqual([
      'portal.change_request.approve',
      'portal.uat.sign_off',
      'portal.users.manage',
    ]);
    // Every portal grant is at the customer's company; the own picture (PROD-U45) is the one `own` grant.
    const { 'profile.avatar.write': picture, ...portal } = admin;
    expect(picture).toBe('own');
    expect(new Set(Object.values(portal))).toEqual(new Set(['customer_org']));
  });

  it('keeps every portal P5 permission on portal roles only, and every staff one off them', () => {
    for (const permission of P5_PERMISSIONS) {
      const info = PERMISSION_BY_KEY.get(permission)!;
      const portal = permission.startsWith('portal.');
      expect(info.kind === 'portal', permission).toBe(portal);
      for (const role of ['customer_user', 'customer_admin', 'vendor_user'] as const) {
        if (!portal) expect(DEFAULT_ROLE_PERMISSIONS[role][permission], role).toBeUndefined();
      }
    }
  });

  it('never lets a portal user act on internal project work, cost or rates', () => {
    for (const role of ['customer_user', 'customer_admin'] as const) {
      const keys = Object.keys(DEFAULT_ROLE_PERMISSIONS[role]);
      // Their own profile picture (PROD-U45) is the one grant outside the portal group.
      expect(
        keys.filter((p) => !p.startsWith('portal.')),
        role,
      ).toEqual(['profile.avatar.write']);
    }
  });

  it('keeps cost rates and labour cost with Finance, Management and the Founder', () => {
    for (const permission of [
      'cost_rate.read',
      'cost_rate.write',
      'timesheet.cost.read',
    ] as const) {
      const holders = ROLE_KEYS.filter(
        (r) => DEFAULT_ROLE_PERMISSIONS[r][permission] !== undefined,
      );
      expect(holders.sort(), permission).toEqual(['finance', 'founder', 'management']);
    }
  });

  it('lets PMO and the Operations Head read and decide every handover, and PMO prepare every one', () => {
    for (const role of ['pmo', 'operations_head'] as const) {
      expect(DEFAULT_ROLE_PERMISSIONS[role]['project.handover.read'], role).toBe('all');
      expect(DEFAULT_ROLE_PERMISSIONS[role]['project.handover.decide'], role).toBe('all');
      expect(DEFAULT_ROLE_PERMISSIONS[role]['project.read'], role).toBe('all');
    }
    expect(DEFAULT_ROLE_PERMISSIONS.pmo['project.handover.write']).toBe('all');
    expect(DEFAULT_ROLE_PERMISSIONS.pmo['project.handover.submit']).toBe('all');
    expect(DEFAULT_ROLE_PERMISSIONS.sales['project.handover.submit']).toBe('own');
  });

  it('never narrows a project read below what the role already reads everywhere', () => {
    for (const role of ['management', 'finance', 'accountant', 'pmo', 'operations_head'] as const) {
      expect(DEFAULT_ROLE_PERMISSIONS[role]['project.read'], role).toBe('all');
      expect(DEFAULT_ROLE_PERMISSIONS[role]['pm.work_item.read'], role).toBe('all');
    }
  });

  it('lets every staff role record and submit its own time, and no portal role', () => {
    for (const role of ROLE_KEYS) {
      const kind = ACCESS_ROLE_CATALOGUE.find((r) => r.key === role)!.kind;
      const scope = DEFAULT_ROLE_PERMISSIONS[role]['timesheet.write'];
      // P7 (H01): hr holds no project member grants by default; a person who records time also holds a role that has them.
      if (kind === 'portal' || role === 'hr') expect(scope, role).toBeUndefined();
      else expect(scope, role).toBeDefined();
    }
  });
});

describe('P5 approval workflows (0224 and 0227 seeds)', () => {
  it('parses every seeded spec under the workflow write schema', () => {
    for (const seed of P5_WORKFLOW_SEEDS) {
      expect(seed.key).toBe(seed.spec.documentType);
      const parsed = WorkflowWriteSpecSchema.safeParse(seed.spec);
      expect(parsed.success, `${seed.key}: ${JSON.stringify(parsed.error?.issues)}`).toBe(true);
    }
    expect(P5_WORKFLOW_SEEDS.map((s) => s.key)).toEqual([
      'project_budget',
      'change_request',
      'uat_waiver',
      'project_cancellation',
      'timesheet_entry',
    ]);
    expect(P5_WORKFLOWS_PENDING).toEqual([]);
  });

  it('keeps one person per step and a base step in every spec', () => {
    for (const { spec } of P5_WORKFLOW_SEEDS) {
      expect(spec.distinctApprovers, spec.documentType).toBe(true);
      expect(spec.steps.length, spec.documentType).toBeGreaterThan(0);
    }
  });

  // AD8: above NPR 1,000,000 the Founder approves, unless the Founder raised it: then a second Management approval.
  it.each([PROJECT_BUDGET_WORKFLOW_SPEC, CHANGE_REQUEST_WORKFLOW_SPEC, UAT_WAIVER_WORKFLOW_SPEC])(
    'splits the Founder band on who raised the request in $documentType (AD8)',
    (spec) => {
      const founder = spec.rules.find((r) => r.id === 'founder')!;
      const second = spec.rules.find((r) => r.id === 'management_second')!;
      expect(founder.add).toMatchObject({ kind: 'role', role: 'founder' });
      expect(second.add).toMatchObject({ kind: 'role', role: 'management' });
      expect(founder.when).toEqual({
        all: [
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: false },
        ],
      });
      expect(second.when).toEqual({
        all: [
          { field: 'amountNpr', op: 'gt', value: '1000000.00' },
          { field: 'requesterIsFounder', op: 'eq', value: true },
        ],
      });
      // No step of the spec ever names the Founder unconditionally.
      expect(spec.steps.some((s) => s.role === 'founder')).toBe(false);
    },
  );

  it('routes budgets and waivers to Management at every amount (D-P5-09, D-P5-12)', () => {
    for (const spec of [PROJECT_BUDGET_WORKFLOW_SPEC, UAT_WAIVER_WORKFLOW_SPEC]) {
      expect(spec.steps).toEqual([expect.objectContaining({ kind: 'role', role: 'management' })]);
    }
  });

  it('routes every project cancellation to Management alone, with no amount rules (0226)', () => {
    expect(PROJECT_CANCELLATION_WORKFLOW_SPEC).toEqual({
      documentType: 'project_cancellation',
      steps: [
        {
          id: 'management',
          kind: 'role',
          role: 'management',
          reason: 'Base route: Management approves every project cancellation',
        },
      ],
      rules: [],
      distinctApprovers: true,
      sla: PROJECT_BUDGET_WORKFLOW_SPEC.sla,
    });
  });

  it('adds Management to a change request above NPR 100,000', () => {
    const management = CHANGE_REQUEST_WORKFLOW_SPEC.rules.find((r) => r.id === 'management')!;
    expect(management.when).toEqual({ field: 'amountNpr', op: 'gt', value: '100000.00' });
  });

  it('routes a descope on its magnitude, so a negative change request reaches Management and the Founder', () => {
    const facts = (npr: string) =>
      changeRequestApprovalFacts({
        nprEquivalent: npr,
        requesterIsFounder: false,
        projectId: '00000000-0000-4000-8000-000000000001',
      });
    expect(facts('-150000.00')).toMatchObject({ amountNpr: '150000.00', direction: 'descope' });
    expect(facts('-1000000.01')).toMatchObject({
      amountNpr: '1000000.01',
      requiresSignedAddendum: true,
    });
    expect(facts('-100000.00')).toMatchObject({
      amountNpr: '100000.00',
      requiresSignedAddendum: false,
    });
    // The amount the spec compares is never signed, so the write schema's unsigned threshold applies to it.
    expect(facts('-2500000.00').amountNpr.startsWith('-')).toBe(false);
  });

  it('routes a timesheet entry to the line manager, then the Project Manager, each falling back to Operations Head then Management (D-P5-11)', () => {
    const fallbackRoles = ['operations_head', 'management'];
    expect(TIMESHEET_ENTRY_WORKFLOW_SPEC.steps).toEqual([
      expect.objectContaining({ id: 'line_manager', kind: 'department_head', fallbackRoles }),
      expect.objectContaining({
        id: 'project_manager',
        kind: 'fact_user',
        fact: 'projectManagerUserId',
        fallbackRoles,
      }),
    ]);
    expect(TIMESHEET_ENTRY_WORKFLOW_SPEC.steps[0]).not.toHaveProperty('fallbackRole');
    expect(TIMESHEET_ENTRY_WORKFLOW_SPEC.rules).toEqual([]);
    expect(TIMESHEET_ENTRY_WORKFLOW_SPEC.distinctApprovers).toBe(true);
  });
});

// P7 Platform (X-P10): the audit export, webhooks, connections, API clients and alert settings.
const P7_PLATFORM_KEYS: readonly string[] = [
  'audit.export',
  'integrations.webhooks.read',
  'integrations.webhooks.write',
  'integrations.webhooks.replay',
  'integrations.connections.read',
  'integrations.connections.write',
  'integrations.api_clients.read',
  'integrations.api_clients.write',
  'admin.alerts.write',
];

describe('P7 Platform access catalogue (X-P10)', () => {
  it('lists the nine Platform keys once, as Founder-only switches', () => {
    for (const key of P7_PLATFORM_KEYS) {
      expect((PERMISSIONS as readonly string[]).includes(key), key).toBe(true);
      expect(PERMISSION_BY_KEY.get(key as Permission), key).toMatchObject({
        kind: 'onOff',
        scopesFor: { staff: ['all'], portal: [] },
      });
      expect(defaultScopeFor('founder', key as Permission), key).toBe('all');
      for (const role of ROLE_KEYS.filter((r) => r !== 'founder')) {
        expect(defaultScopeFor(role, key as Permission), `${role} ${key}`).toBeNull();
      }
      expect(ADMIN_CONFIRM_PERMISSIONS.has(key as Permission), key).toBe(true);
    }
  });

  it('uses the catalogue labels of the Platform ledger', () => {
    const labels: readonly (readonly [string, string])[] = [
      ['audit.export', 'Export the audit log'],
      ['integrations.webhooks.read', 'See webhooks and their deliveries'],
      ['integrations.webhooks.write', 'Add, change, pause and delete webhooks'],
      ['integrations.webhooks.replay', 'Send a webhook delivery again'],
      ['integrations.connections.read', 'See connections and their call log'],
      ['integrations.connections.write', 'Add, test and disable connections; retry a failed call'],
      ['integrations.api_clients.read', 'See API clients'],
      ['integrations.api_clients.write', 'Create and revoke API clients'],
      ['admin.alerts.write', 'Change alert settings and send a test alert'],
    ];
    for (const [key, label] of labels) {
      expect(PERMISSION_BY_KEY.get(key as Permission)?.label, key).toBe(label);
    }
  });

  it('puts the audit export and alert settings under Administration', () => {
    const administration = ACCESS_PERMISSION_GROUPS.find((g) => g.key === 'administration');
    expect(administration?.permissions).toContain('audit.export');
    expect(administration?.permissions).toContain('admin.alerts.write');
  });

  it('adds the Integrations group after Administration with the seven integrations keys in order', () => {
    const keys = ACCESS_PERMISSION_GROUPS.map((g) => g.key);
    expect(keys.indexOf('integrations')).toBe(keys.indexOf('administration') + 1);
    const integrations = ACCESS_PERMISSION_GROUPS.find((g) => g.key === 'integrations');
    expect(integrations?.label).toBe('Integrations');
    expect(integrations?.permissions).toEqual(
      P7_PLATFORM_KEYS.filter((key) => key.startsWith('integrations.')),
    );
  });
});

describe('project catalogue texts (access#13)', () => {
  it('says plan edits are not limited to the project manager, and what project cost reveals', () => {
    expect(PERMISSION_BY_KEY.get('project.write')!.risk).toContain('not only its project manager');
    const cost = PERMISSION_BY_KEY.get('project.cost.read')!.risk;
    expect(cost).toContain('See project budgets');
    expect(cost).not.toContain('budget cost');
  });
});
