// Pure catalogue of roles, areas, permission groups, permissions, default level rules,
// maker-checker conflict pairs, and plain-language labels for Access Settings (U20b).
// Zero database I/O; every permission in PERMISSIONS and every role in ROLE_KEYS is listed once.
import {
  type AccessAreaInfo,
  type AccessConflictRule,
  type AccessLevel,
  type AccessLevelRule,
  type AccessLevelRuleDefaults,
  type AccessPermissionGroup,
  type AccessPermissionInfo,
  type AccessRoleInfo,
  type AccessScope,
  type AccessSettingAreaKey,
  DEFAULT_ROLE_PERMISSIONS,
  LEAD_INTAKE_ROLE_KEYS,
  LEVEL_RULE_AREAS,
  type LevelRuleArea,
  type ManagerAssignmentRule,
  P5_FOUNDER_THRESHOLD_NPR,
  P5_MANAGEMENT_THRESHOLD_NPR,
  type Permission,
  type RoleKey,
  SOD_PERMISSIONS,
  type StaffAssignmentRule,
  type StepSpec,
  type WorkflowSpec,
} from '@bos/contracts';

export type RoleCatalogueEntry = Omit<AccessRoleInfo, 'peopleCount'>;

/** All fixed roles in display order (Founder first, staff roles, then portal roles). */
export const ACCESS_ROLE_CATALOGUE: readonly RoleCatalogueEntry[] = [
  {
    key: 'founder',
    label: 'Founder',
    description: 'Full access to everything in Business OS.',
    kind: 'founder',
    locked: true,
  },
  {
    key: 'management',
    label: 'Management',
    description: 'Company-wide oversight and approvals across sales and billing.',
    kind: 'staff',
    locked: false,
  },
  {
    key: 'finance',
    label: 'Finance',
    description:
      'Issues invoices, verifies payments and vendor bank accounts, and requests payments.',
    kind: 'staff',
    locked: false,
  },
  {
    key: 'accountant',
    label: 'Accountant',
    description:
      'Prepares sales orders, drafts invoices, enters vendor bills, and records payments.',
    kind: 'staff',
    locked: false,
  },
  {
    key: 'sales',
    label: 'Sales',
    description: 'Works leads, opportunities, customers, and quotations.',
    kind: 'staff',
    locked: false,
  },
  {
    key: 'marketing',
    label: 'Marketing',
    description: 'Creates, qualifies, and hands over leads to Sales.',
    kind: 'staff',
    locked: false,
  },
  {
    key: 'pmo',
    label: 'PMO',
    description: 'Reviews customer and vendor verification and tracks incoming sales.',
    kind: 'staff',
    locked: false,
  },
  {
    key: 'operations_head',
    label: 'Operations Head',
    description: 'Oversees operations and reads incoming sales records.',
    kind: 'staff',
    locked: false,
  },
  {
    key: 'procurement',
    label: 'Procurement',
    description: 'Handles purchase requests, sourcing, purchase orders, and vendors.',
    kind: 'staff',
    locked: false,
  },
  {
    key: 'warehouse',
    label: 'Warehouse',
    description: 'Confirms goods receipts against purchase orders.',
    kind: 'staff',
    locked: false,
  },
  {
    key: 'operations_officer',
    label: 'Operations Officer',
    description: 'Raises purchase requests and handles day-to-day operations.',
    kind: 'staff',
    locked: false,
  },
  {
    key: 'hr',
    label: 'HR',
    description: 'Keeps employee records, leave, attendance and reviews.',
    kind: 'staff',
    locked: false,
  },
  {
    key: 'customer_user',
    label: 'Customer portal user',
    description:
      'External customer contact viewing quotations, invoices, and projects, and raising change requests in the portal.',
    kind: 'portal',
    locked: false,
  },
  {
    key: 'customer_admin',
    label: 'Customer portal admin',
    description:
      "External customer administrator who manages their company's portal users, approves change requests, and signs off acceptance testing.",
    kind: 'portal',
    locked: false,
  },
  {
    key: 'vendor_user',
    label: 'Vendor portal user',
    description: 'External vendor contact viewing orders and submitting bills in the portal.',
    kind: 'portal',
    locked: false,
  },
];

export const ROLE_BY_KEY: ReadonlyMap<RoleKey, RoleCatalogueEntry> = new Map(
  ACCESS_ROLE_CATALOGUE.map((role) => [role.key, role]),
);

/** The nine business areas shown on Access > By area, in display order (spec 3.1 + R2, R3). */
export const ACCESS_AREA_CATALOGUE: readonly AccessAreaInfo[] = [
  {
    key: 'leads',
    label: 'Leads',
    seePermission: 'crm.lead.read',
    actionPermissions: ['crm.lead.write', 'crm.lead.reopen'],
    hasAssignment: true,
    supportsDepartment: true,
  },
  {
    key: 'opportunities',
    label: 'Opportunities',
    seePermission: 'crm.opportunity.read',
    actionPermissions: ['crm.opportunity.write', 'crm.opportunity.reopen'],
    hasAssignment: true,
    supportsDepartment: true,
  },
  {
    key: 'quotations',
    label: 'Quotations',
    seePermission: 'quotation.read',
    actionPermissions: [
      'quotation.draft',
      'quotation.submit',
      'quotation.send',
      'quotation.record_acceptance',
      'quotation.revise',
      'quotation.cost.read',
    ],
    hasAssignment: false,
    followsArea: 'opportunities',
    supportsDepartment: true,
  },
  {
    key: 'sales_orders',
    label: 'Sales orders',
    seePermission: 'sales_order.read',
    actionPermissions: [
      'sales_order.confirm',
      'sales_order.mark_billable',
      'sales_order.delivery_release',
    ],
    hasAssignment: false,
    supportsDepartment: false,
  },
  {
    key: 'invoices',
    label: 'Invoices',
    seePermission: 'invoice.read',
    actionPermissions: [
      'invoice.draft',
      'invoice.submit',
      'invoice.issue',
      'invoice.credit_note',
      'vat.sales.read',
    ],
    hasAssignment: false,
    supportsDepartment: false,
  },
  {
    key: 'procurement',
    label: 'Procurement',
    seePermission: 'procurement.pr.read',
    actionPermissions: [
      'procurement.pr.create',
      'procurement.sourcing',
      'procurement.po.issue',
      'procurement.receipt.confirm',
    ],
    hasAssignment: false,
    supportsDepartment: true,
  },
  {
    key: 'payables',
    label: 'Payables',
    seePermission: 'payables.bill.read',
    actionPermissions: [
      'payables.bill.enter',
      'payables.payment.request',
      'payables.vat_register.read',
    ],
    hasAssignment: false,
    supportsDepartment: false,
  },
  {
    key: 'approvals',
    label: 'Approvals',
    seePermission: 'approvals.requests.read',
    actionPermissions: [
      'approvals.requests.act',
      'approvals.requests.reroute',
      'approvals.definitions.read',
      'approvals.definitions.write',
      'approvals.definitions.publish',
      'approvals.groups.write',
      'approvals.delegations.write',
    ],
    hasAssignment: false,
    supportsDepartment: false,
  },
  {
    key: 'documents',
    label: 'Documents',
    seePermission: 'documents.read',
    actionPermissions: ['documents.upload'],
    hasAssignment: false,
    supportsDepartment: false,
  },
];

export const AREA_BY_KEY: ReadonlyMap<AccessSettingAreaKey, AccessAreaInfo> = new Map(
  ACCESS_AREA_CATALOGUE.map((area) => [area.key, area]),
);

export const AREA_BY_SEE_PERMISSION: ReadonlyMap<Permission, AccessAreaInfo> = new Map(
  ACCESS_AREA_CATALOGUE.map((area) => [area.seePermission, area]),
);

/** Singular lowercase noun per area for plain-language warnings (W5). */
export const AREA_SINGULAR_NOUN: Readonly<Record<AccessSettingAreaKey, string>> = {
  leads: 'lead',
  opportunities: 'opportunity',
  quotations: 'quotation',
  sales_orders: 'sales order',
  invoices: 'invoice',
  procurement: 'purchase request',
  payables: 'vendor bill',
  approvals: 'approval request',
  documents: 'document',
};

/** Plural lowercase noun per area for plain-language warnings and summaries. */
export const AREA_PLURAL_NOUN: Readonly<Record<AccessSettingAreaKey, string>> = {
  leads: 'leads',
  opportunities: 'opportunities',
  quotations: 'quotations',
  sales_orders: 'sales orders',
  invoices: 'invoices',
  procurement: 'purchase requests',
  payables: 'vendor bills',
  approvals: 'approval requests',
  documents: 'documents',
};

/**
 * The department-reach switch of each area as the contracts define it (`LEVEL_RULE_AREAS`): its see
 * permission, the write it pairs with (`editPermission`), whether its records carry a department,
 * and the default switches. Migration 0088 and the role cache's code defaults derive from the same
 * list, so Settings > Access reads it rather than keep a copy. `ACCESS_AREA_CATALOGUE` repeats
 * `seePermission` and `supportsDepartment` for the wire shape; a test holds the two equal.
 */
export const LEVEL_RULE_AREA_BY_KEY: ReadonlyMap<AccessSettingAreaKey, LevelRuleArea> = new Map(
  (LEVEL_RULE_AREAS as readonly LevelRuleArea[]).map((area) => [
    area.key as AccessSettingAreaKey,
    area,
  ]),
);

/** Default manager/head department-level switches per area (D50, D51). */
export const DEFAULT_LEVEL_RULES: Readonly<Record<AccessSettingAreaKey, AccessLevelRuleDefaults>> =
  Object.fromEntries(
    [...LEVEL_RULE_AREA_BY_KEY].map(([key, area]) => [
      key,
      {
        managersSeeDepartment: area.managersSeeDepartment,
        headsSeeDepartment: area.headsSeeDepartment,
      },
    ]),
  ) as Record<AccessSettingAreaKey, AccessLevelRuleDefaults>;

/**
 * The permissions one area's switch writes level rows for: the see permission and, where the area
 * pairs one, the edit permission (D50: a Sales manager hands a staff member's lead over, which is a
 * write). Empty for an area whose records carry no department.
 */
export function levelRulePermissions(areaKey: AccessSettingAreaKey): Permission[] {
  const area = LEVEL_RULE_AREA_BY_KEY.get(areaKey);
  if (area === undefined || !area.supportsDepartment) return [];
  return area.editPermission === undefined
    ? [area.seePermission]
    : [area.seePermission, area.editPermission];
}

/** The area whose switch governs a see or edit permission, and which of the two it is. */
export const LEVEL_AREA_BY_PERMISSION: ReadonlyMap<
  Permission,
  { area: AccessSettingAreaKey; edit: boolean }
> = new Map(
  [...LEVEL_RULE_AREA_BY_KEY].flatMap(([key, area]) => {
    if (!area.supportsDepartment) return [];
    const entries: [Permission, { area: AccessSettingAreaKey; edit: boolean }][] = [
      [area.seePermission, { area: key, edit: false }],
    ];
    if (area.editPermission !== undefined) {
      entries.push([area.editPermission, { area: key, edit: true }]);
    }
    return entries;
  }),
);

/**
 * Whether an area switch widens `role`'s grant of `scope` on `permission` to the department, the
 * rule migration 0088 and `DEFAULT_ROLE_PERMISSION_LEVELS` apply: staff roles only (the Founder
 * reaches everything, portal users hold no department), a grant the role already holds below the
 * department (a level row never creates access), and no edit row for the lead intake roles, which
 * hold the write only to start a lead for Sales (the contracts' `editsArea`).
 */
export function levelSwitchWidens(
  role: RoleKey,
  permission: Permission,
  scope: AccessScope | null,
): boolean {
  const entry = LEVEL_AREA_BY_PERMISSION.get(permission);
  if (entry === undefined) return false;
  if (ROLE_BY_KEY.get(role)?.kind !== 'staff') return false;
  if (scope === null || reachRank(scope) >= reachRank('department')) return false;
  if (entry.edit && (LEAD_INTAKE_ROLE_KEYS as readonly RoleKey[]).includes(role)) return false;
  return true;
}

/**
 * Whether a member of `level` gets the area's department row. The role cache gives a member the
 * most senior row at or below their level, so a head with no head row keeps the manager row: heads
 * reach the department when either switch is on.
 */
export function levelReachesDepartment(
  level: AccessLevel,
  rule: Pick<AccessLevelRule, 'managersSeeDepartment' | 'headsSeeDepartment'> | undefined,
): boolean {
  if (rule === undefined) return false;
  switch (level) {
    case 'staff':
      return false;
    case 'manager':
      return rule.managersSeeDepartment;
    case 'head':
      return rule.headsSeeDepartment || rule.managersSeeDepartment;
  }
}

/** One `app.role_permission_levels` row the switches imply; the scope is always the department. */
export interface ImpliedLevelRow {
  role: RoleKey;
  permission: Permission;
  minLevel: 'manager' | 'head';
}

/**
 * Every level row the given grants and switches imply: per area switch that is on, a row at that
 * level for each of the area's see and edit permissions and each role the switch widens there.
 * Materialising, reconciling and Check a person all go through this, and with the default grants
 * and switches it equals `DEFAULT_ROLE_PERMISSION_LEVELS`.
 */
export function impliedLevelRows(
  grantMap: ReadonlyMap<string, AccessScope | null>,
  levelRules: readonly Pick<
    AccessLevelRule,
    'area' | 'managersSeeDepartment' | 'headsSeeDepartment'
  >[],
): ImpliedLevelRow[] {
  const rows: ImpliedLevelRow[] = [];
  for (const rule of levelRules) {
    const permissions = levelRulePermissions(rule.area);
    for (const permission of permissions) {
      for (const role of ACCESS_ROLE_CATALOGUE) {
        const scope = grantMap.get(`${role.key}:${permission}`) ?? null;
        if (!levelSwitchWidens(role.key, permission, scope)) continue;
        if (rule.managersSeeDepartment) {
          rows.push({ role: role.key, permission, minLevel: 'manager' });
        }
        if (rule.headsSeeDepartment) rows.push({ role: role.key, permission, minLevel: 'head' });
      }
    }
  }
  return rows;
}

/**
 * Every permission in PERMISSIONS grouped in display order for Access > By role.
 * The nine area groups come first, followed by the remaining operational, admin, and portal groups.
 */
export const ACCESS_PERMISSION_GROUPS: readonly AccessPermissionGroup[] = [
  {
    key: 'leads',
    label: 'Leads',
    permissions: ['crm.lead.read', 'crm.lead.write', 'crm.lead.reopen'],
  },
  {
    key: 'opportunities',
    label: 'Opportunities',
    permissions: ['crm.opportunity.read', 'crm.opportunity.write', 'crm.opportunity.reopen'],
  },
  {
    key: 'quotations',
    label: 'Quotations',
    permissions: [
      'quotation.read',
      'quotation.draft',
      'quotation.submit',
      'quotation.send',
      'quotation.record_acceptance',
      'quotation.revise',
      'quotation.cost.read',
    ],
  },
  {
    key: 'contracts',
    label: 'Contracts',
    permissions: [
      'contract.read',
      'contract.draft',
      'contract.submit',
      'contract.send',
      'contract.sign',
      'contract.terminate',
    ],
  },
  {
    key: 'sales_orders',
    label: 'Sales orders',
    permissions: [
      'sales_order.read',
      'sales_order.confirm',
      'sales_order.mark_billable',
      'sales_order.delivery_release',
    ],
  },
  {
    key: 'invoices',
    label: 'Invoices',
    permissions: [
      'invoice.read',
      'invoice.draft',
      'invoice.submit',
      'invoice.issue',
      'invoice.credit_note',
      'vat.sales.read',
    ],
  },
  {
    key: 'procurement',
    label: 'Procurement',
    permissions: [
      'procurement.pr.read',
      'procurement.pr.create',
      'procurement.sourcing',
      'procurement.po.issue',
      'procurement.receipt.confirm',
      'procurement.report.read',
    ],
  },
  {
    key: 'catalogue',
    label: 'Items',
    permissions: ['catalogue.read', 'catalogue.write', 'catalogue.price.write'],
  },
  {
    key: 'inventory',
    label: 'Inventory',
    permissions: [
      'inventory.stock.read',
      'inventory.cost.read',
      'inventory.warehouse.manage',
      'inventory.stock.move',
      'inventory.delivery.prepare',
      'inventory.delivery.dispatch',
      'inventory.delivery.acknowledge',
      'inventory.return.manage',
      'inventory.adjustment.request',
      'inventory.count.manage',
      'inventory.count.enter',
      'inventory.reorder.manage',
      'inventory.report.read',
    ],
  },
  {
    key: 'payables',
    label: 'Payables',
    permissions: [
      'payables.bill.read',
      'payables.bill.enter',
      'payables.payment.request',
      'payables.vat_register.read',
    ],
  },
  {
    key: 'approvals',
    label: 'Approvals',
    permissions: [
      'approvals.requests.read',
      'approvals.requests.act',
      'approvals.requests.reroute',
      'approvals.definitions.read',
      'approvals.definitions.write',
      'approvals.definitions.publish',
      'approvals.groups.write',
      'approvals.delegations.write',
    ],
  },
  { key: 'documents', label: 'Documents', permissions: ['documents.read', 'documents.upload'] },
  {
    key: 'customers',
    label: 'Customers',
    permissions: [
      'customer.read',
      'customer.write',
      'customer.merge',
      'customers.credit_limit.write',
      'customers.owner.write',
    ],
  },
  {
    key: 'partners',
    label: 'Partners',
    permissions: ['partners.read', 'partners.write'],
  },
  {
    key: 'verification',
    label: 'Verification',
    permissions: ['verification.read', 'verification.review'],
  },
  {
    key: 'payments_receivables',
    label: 'Payments and receivables',
    permissions: [
      'payment.read',
      'payment.record',
      'payment.verify',
      'payment.allocate',
      'ar.read',
      'credit.override',
      'receivables.hold.manage',
      'receivables.reminder.send',
    ],
  },
  {
    key: 'vendors',
    label: 'Vendors',
    permissions: [
      'vendor.read',
      'vendor.write',
      'vendor.activate',
      'vendor.bank.propose',
      'vendor.bank.verify',
    ],
  },
  { key: 'memos', label: 'Memos', permissions: ['memo.read', 'memo.create', 'memo.update'] },
  {
    key: 'administration',
    label: 'Administration',
    permissions: [
      'admin.users.read',
      'admin.users.invite',
      'profile.avatar.write',
      'admin.roles.read',
      'admin.roles.write',
      'admin.settings.write',
      'settings.finance.write',
      'settings.fx_rate.write',
      'audit.read',
      'email_delivery.read',
      'email_delivery.resend',
      'audit.export',
      'admin.alerts.write',
      'diagnostics.read',
      'diagnostics.portal.read',
      'diagnostics.values.read',
      'diagnostics.export',
      'diagnostics.manage',
    ],
  },
  // P7 Platform (X-P10): webhooks, connections to outside services and API clients. Founder only by default.
  {
    key: 'integrations',
    label: 'Integrations',
    permissions: [
      'integrations.webhooks.read',
      'integrations.webhooks.write',
      'integrations.webhooks.replay',
      'integrations.connections.read',
      'integrations.connections.write',
      'integrations.api_clients.read',
      'integrations.api_clients.write',
    ],
  },
  {
    key: 'portal',
    label: 'Portal access',
    permissions: [
      'portal.quotation.read',
      'portal.quotation.respond',
      'portal.invoice.read',
      'portal.payment.submit',
      'portal.vendor.read',
      'portal.vendor.submit',
      'portal.project.read',
      'portal.project.comment',
      'portal.document.upload',
      'portal.change_request.submit',
      'portal.change_request.approve',
      'portal.uat.sign_off',
      'portal.users.manage',
      'portal.contract.read',
      'portal.contract.sign',
    ],
  },
  // P5 projects and delivery (US-204 to US-219). No Settings > Access area of their own yet, so no level switch.
  {
    key: 'handovers',
    label: 'Handovers',
    permissions: [
      'project.handover.read',
      'project.handover.write',
      'project.handover.submit',
      'project.handover.decide',
    ],
  },
  {
    key: 'projects',
    label: 'Projects',
    permissions: [
      'project.read',
      'project.create',
      'project.write',
      'project.activate',
      'project.hold',
      'project.reassign_pm',
      'project.milestone.write',
      'project.close',
      'project.cost.read',
      'project.billing_rates.manage',
    ],
  },
  {
    key: 'project_budgets',
    label: 'Project budgets',
    permissions: ['project.budget.read', 'project.budget.write', 'project.budget.submit'],
  },
  {
    key: 'work_items',
    label: 'Project work',
    permissions: [
      'pm.work_item.read',
      'pm.work_item.write',
      'pm.work_item.assign',
      'pm.work_item.progress',
      'pm.state.write',
      'pm.label.write',
      'pm.cycle.write',
      'pm.view.write',
    ],
  },
  {
    key: 'timesheets',
    label: 'Timesheets and cost rates',
    permissions: [
      'timesheet.read',
      'timesheet.write',
      'timesheet.submit',
      'timesheet.cost.read',
      'cost_rate.read',
      'cost_rate.write',
    ],
  },
  {
    key: 'change_requests',
    label: 'Change requests',
    permissions: [
      'change_request.read',
      'change_request.create',
      'change_request.assess',
      'change_request.submit',
      'change_request.apply',
    ],
  },
  {
    key: 'uat',
    label: 'Acceptance testing',
    permissions: ['uat.read', 'uat.write', 'uat.submit', 'uat.waiver.request'],
  },
  {
    key: 'people_employees',
    label: 'Employees',
    permissions: [
      'employee.directory.read',
      'employee.read',
      'employee.write',
      'employee.personal.read',
      'employee.personal.write',
      'employee.identifier.read',
      'employee.bank.read',
      'employee.bank.write',
      'employee.document.read',
      'employee.document.restricted.read',
      'employee.document.write',
      'people.structure.manage',
      'people.retention.manage',
    ],
  },
  {
    key: 'people_calendar',
    label: 'Work calendar',
    permissions: ['calendar.read', 'calendar.manage'],
  },
  {
    key: 'people_leave',
    label: 'Leave',
    permissions: [
      'leave.read',
      'leave.sensitive.read',
      'leave.request',
      'leave.balance.adjust',
      'leave.config.manage',
    ],
  },
  {
    key: 'people_expenses',
    label: 'Expenses',
    permissions: [
      'expense.read',
      'expense.claim',
      'expense.config.manage',
      'expense.advance.recover',
    ],
  },
  {
    key: 'people_attendance',
    label: 'Attendance',
    permissions: [
      'attendance.read',
      'attendance.checkin',
      'attendance.correct',
      'attendance.location.read',
      'attendance.raw.read',
      'attendance.import',
      'attendance.config.manage',
      'attendance.period.lock',
    ],
  },
  {
    key: 'people_performance',
    label: 'Performance',
    permissions: ['performance.read', 'performance.respond', 'performance.manage'],
  },
  {
    key: 'people_payroll_inputs',
    label: 'Payroll inputs',
    permissions: [
      'payroll_input.read',
      'payroll_input.prepare',
      'payroll_input.lock',
      'payroll_input.manual.approve',
    ],
  },
  // P7 Finance (F00).
  {
    key: 'payments_made',
    label: 'Payments made',
    permissions: ['ap.read', 'payables.payout.record', 'payables.payout.confirm'],
  },
  {
    key: 'general_ledger',
    label: 'Ledger',
    permissions: [
      'gl.account.read',
      'gl.account.write',
      'gl.rules.write',
      'gl.journal.read',
      'gl.report.read',
      'gl.journal.prepare',
      'gl.books.manage',
      'gl.exception.resolve',
      'gl.books.open',
      'gl.period.close',
      'gl.period.post_soft_closed',
      'fx.revalue',
    ],
  },
  {
    key: 'bank',
    label: 'Bank and cash',
    permissions: [
      'bank.read',
      'bank.entry.record',
      'bank.entry.confirm',
      'bank.statement.import',
      'bank.reconcile',
    ],
  },
  {
    key: 'tax_returns',
    label: 'Tax returns',
    permissions: ['tax.register.read', 'tax.return.prepare', 'tax.return.file'],
  },
  {
    key: 'fixed_assets',
    label: 'Fixed assets',
    permissions: ['asset.read', 'asset.write', 'asset.depreciate'],
  },
  {
    key: 'payroll',
    label: 'Payroll',
    permissions: [
      'payroll.config.write',
      'payroll.salary.read',
      'payroll.salary.write',
      'payroll.run.read',
      'payroll.run.prepare',
      'payroll.payslip.publish',
      'payroll.payslip.read',
      'payroll.report.read',
      'payroll.payout.read',
    ],
  },
  { key: 'reports', label: 'Reports', permissions: ['reports.commercial.read', 'reports.export'] },
  { key: 'document_templates', label: 'Document templates', permissions: ['templates.manage'] },
  { key: 'comments', label: 'Comments', permissions: ['comments.moderate'] },
];

const SOD_SET: ReadonlySet<Permission> = new Set(SOD_PERMISSIONS);

const RECORD_CRM_READ: AccessScope[] = ['assigned', 'own', 'department', 'all'];
const RECORD_DEPT: AccessScope[] = ['own', 'department', 'all'];
const RECORD_NO_DEPT: AccessScope[] = ['own', 'all'];
const ON_OFF_STAFF: AccessScope[] = ['all'];
const PORTAL_ONLY: AccessScope[] = ['customer_org'];
/** P7 (F00): a person's own records only, never another person's (payroll.payslip.read). */
const RECORD_OWN_ONLY: AccessScope[] = ['own'];

function perm(
  key: Permission,
  label: string,
  kind: AccessPermissionInfo['kind'],
  staffScopes: AccessScope[],
  portalScopes: AccessScope[],
  risk?: string,
): AccessPermissionInfo {
  return {
    key,
    label,
    kind,
    ...(risk === undefined ? {} : { risk }),
    separationOfDuties: SOD_SET.has(key),
    scopesFor: { staff: staffScopes, portal: portalScopes },
  };
}

/** Catalogue entry for every permission in PERMISSIONS. */
export const ACCESS_PERMISSION_CATALOGUE: readonly AccessPermissionInfo[] = [
  // Leads
  perm('crm.lead.read', 'See leads', 'record', RECORD_CRM_READ, []),
  perm('crm.lead.write', 'Create and edit leads', 'record', RECORD_DEPT, []),
  // Check a person lists actions by label, so the label says the level the code also requires.
  perm(
    'crm.lead.reopen',
    'Reopen lost leads (managers and heads only)',
    'record',
    RECORD_DEPT,
    [],
    'Only managers, heads, and Founders can reopen, even when their role has this.',
  ),
  // Opportunities
  perm('crm.opportunity.read', 'See opportunities', 'record', RECORD_CRM_READ, []),
  perm('crm.opportunity.write', 'Create and edit opportunities', 'record', RECORD_DEPT, []),
  perm(
    'crm.opportunity.reopen',
    'Reopen lost opportunities (managers and heads only)',
    'record',
    RECORD_DEPT,
    [],
    'Only managers, heads, and Founders can reopen, even when their role has this.',
  ),
  // Quotations
  perm('quotation.read', 'See quotations', 'record', RECORD_DEPT, []),
  perm('quotation.draft', 'Draft quotations', 'record', RECORD_DEPT, []),
  perm('quotation.submit', 'Submit quotations for approval', 'record', RECORD_DEPT, []),
  perm('quotation.send', 'Send quotations to customers', 'record', RECORD_DEPT, []),
  perm('quotation.record_acceptance', 'Record customer acceptance', 'record', RECORD_DEPT, []),
  perm('quotation.revise', 'Revise quotations', 'record', RECORD_DEPT, []),
  perm(
    'quotation.cost.read',
    'See cost and margin',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Reveals internal unit costs and profit margins on quotations.',
  ),
  // Sales orders
  perm('sales_order.read', 'See sales orders', 'record', RECORD_NO_DEPT, []),
  perm('sales_order.confirm', 'Confirm sales orders', 'onOff', ON_OFF_STAFF, []),
  perm('sales_order.mark_billable', 'Mark schedule lines billable', 'onOff', ON_OFF_STAFF, []),
  perm(
    'sales_order.delivery_release',
    'Release a delivery hold',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Lets a confirmed order be delivered before its advance is paid. Finance releases up to the delivery-hold amount, Management above it, the Founder at any amount, and never the person who created the order, unless that person is a Founder and nobody else may release it: then they give a written reason.',
  ),
  // Invoices
  perm('invoice.read', 'See invoices', 'record', RECORD_NO_DEPT, []),
  perm('invoice.draft', 'Draft invoices', 'onOff', ON_OFF_STAFF, []),
  perm('invoice.submit', 'Submit invoices for approval', 'onOff', ON_OFF_STAFF, []),
  perm(
    'invoice.issue',
    'Issue approved invoices',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Finalises invoices for customer billing and tax reporting.',
  ),
  perm(
    'invoice.credit_note',
    'Issue credit and debit notes',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Adjusts billed amounts on issued invoices.',
  ),
  perm(
    'vat.sales.read',
    'See the sales VAT register',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Lists issued tax invoices, credit notes and debit notes with their VAT, and exports them to CSV.',
  ),
  // Procurement
  perm('procurement.pr.read', 'See purchase requests', 'record', RECORD_DEPT, []),
  perm('procurement.pr.create', 'Create purchase requests', 'record', RECORD_DEPT, []),
  perm('procurement.sourcing', 'Run vendor sourcing and quotes', 'onOff', ON_OFF_STAFF, []),
  perm('procurement.po.issue', 'Issue purchase orders', 'onOff', ON_OFF_STAFF, []),
  perm('procurement.receipt.confirm', 'Confirm goods receipts', 'onOff', ON_OFF_STAFF, []),
  perm('procurement.report.read', 'See procurement reports', 'onOff', ON_OFF_STAFF, []),
  // Catalogue and inventory (P7 Supply)
  perm('catalogue.read', 'See items and categories', 'onOff', ON_OFF_STAFF, []),
  perm('catalogue.write', 'Create and edit items and categories', 'onOff', ON_OFF_STAFF, []),
  perm('catalogue.price.write', 'Set item prices', 'onOff', ON_OFF_STAFF, []),
  perm(
    'inventory.stock.read',
    'See stock, movements, serials and batches',
    'onOff',
    ON_OFF_STAFF,
    [],
  ),
  perm('inventory.cost.read', 'See stock cost and value', 'onOff', ON_OFF_STAFF, []),
  perm('inventory.warehouse.manage', 'Manage warehouses and locations', 'onOff', ON_OFF_STAFF, []),
  perm(
    'inventory.stock.move',
    'Issue, transfer and receive returned stock',
    'onOff',
    ON_OFF_STAFF,
    [],
  ),
  perm('inventory.delivery.prepare', 'Prepare delivery orders', 'onOff', ON_OFF_STAFF, []),
  perm('inventory.delivery.dispatch', 'Dispatch delivery orders', 'onOff', ON_OFF_STAFF, []),
  perm(
    'inventory.delivery.acknowledge',
    'Record that the customer received a delivery',
    'onOff',
    ON_OFF_STAFF,
    [],
  ),
  perm('inventory.return.manage', 'Authorise and settle returns', 'onOff', ON_OFF_STAFF, []),
  perm('inventory.adjustment.request', 'Request stock adjustments', 'onOff', ON_OFF_STAFF, []),
  perm('inventory.count.manage', 'Start and review stock counts', 'onOff', ON_OFF_STAFF, []),
  perm('inventory.count.enter', 'Enter stock counts', 'onOff', ON_OFF_STAFF, []),
  perm('inventory.reorder.manage', 'Manage reorder rules', 'onOff', ON_OFF_STAFF, []),
  perm('inventory.report.read', 'See inventory reports', 'onOff', ON_OFF_STAFF, []),
  // Payables
  perm('payables.bill.read', 'See vendor bills', 'record', RECORD_NO_DEPT, []),
  perm('payables.bill.enter', 'Enter vendor bills', 'onOff', ON_OFF_STAFF, []),
  perm(
    'payables.payment.request',
    'Request vendor payments',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Starts outgoing payment requests for approved vendor bills.',
  ),
  perm('payables.vat_register.read', 'See the VAT register', 'onOff', ON_OFF_STAFF, []),
  // Approvals
  perm('approvals.requests.read', 'See approval requests', 'record', RECORD_NO_DEPT, []),
  perm(
    'approvals.requests.act',
    'Approve or reject requests',
    'onOff',
    ON_OFF_STAFF,
    [],
    'The person who prepared a record still cannot approve it.',
  ),
  perm(
    'approvals.requests.reroute',
    'Reassign approval steps',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Redirects pending approval steps to another eligible approver.',
  ),
  perm('approvals.definitions.read', 'See approval workflows', 'onOff', ON_OFF_STAFF, []),
  perm(
    'approvals.definitions.write',
    'Edit approval workflows',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Changes who must approve quotes, invoices, and payments.',
  ),
  perm(
    'approvals.definitions.publish',
    'Publish approval workflows',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Puts a saved workflow draft in use. Nobody can publish a draft they saved themselves, unless they are a Founder and nobody else may publish: then they give a written reason.',
  ),
  perm('approvals.groups.write', 'Manage approval groups', 'onOff', ON_OFF_STAFF, []),
  perm('approvals.delegations.write', 'Manage approval delegations', 'onOff', ON_OFF_STAFF, []),
  // Documents
  perm('documents.read', 'See documents', 'record', RECORD_NO_DEPT, []),
  perm('documents.upload', 'Upload documents', 'record', RECORD_NO_DEPT, []),
  // Customers
  // Marketing sees only the customers it owns (D55), so this is a reach, not just an on/off switch.
  perm('customer.read', 'See customers', 'record', RECORD_NO_DEPT, []),
  perm('customer.write', 'Create and edit customers', 'onOff', ON_OFF_STAFF, []),
  perm(
    'customer.merge',
    'Merge duplicate customers',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Combines two customer records into one.',
  ),
  perm(
    'customers.credit_limit.write',
    'Set customer credit limits',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Sets how much a customer may owe before new deals go on credit hold.',
  ),
  perm('customers.owner.write', "Change a customer's owner", 'onOff', ON_OFF_STAFF, []),
  // Partners
  perm('partners.read', 'See partners', 'record', RECORD_NO_DEPT, []),
  perm('partners.write', 'Create and edit partners', 'onOff', ON_OFF_STAFF, []),
  // Verification
  perm('verification.read', 'See verification checks', 'record', RECORD_NO_DEPT, []),
  perm(
    'verification.review',
    'Review and decide verification checks',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Approves or rejects customer and vendor verification cases.',
  ),
  // Payments and receivables
  perm('payment.read', 'See customer payments', 'onOff', ON_OFF_STAFF, []),
  perm('payment.record', 'Record customer payments', 'onOff', ON_OFF_STAFF, []),
  perm(
    'payment.verify',
    'Verify customer payments',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Confirms incoming customer payments as verified.',
  ),
  perm('payment.allocate', 'Allocate payments to invoices', 'onOff', ON_OFF_STAFF, []),
  perm('ar.read', 'See receivables aging', 'onOff', ON_OFF_STAFF, []),
  perm(
    'credit.override',
    'Override a credit hold',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Lets a deal go ahead to a sales order although the customer owes more than its credit limit.',
  ),
  // Vendors
  perm('vendor.read', 'See vendors', 'onOff', ON_OFF_STAFF, []),
  perm('vendor.write', 'Create and edit vendors', 'onOff', ON_OFF_STAFF, []),
  perm(
    'vendor.activate',
    'Activate approved vendors',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Enables a vendor for purchase orders and billing.',
  ),
  perm('vendor.bank.propose', 'Propose vendor bank accounts', 'onOff', ON_OFF_STAFF, []),
  perm(
    'vendor.bank.verify',
    'Verify vendor bank accounts',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Confirms vendor bank details before payments can be sent.',
  ),
  // Memos
  perm('memo.read', 'See memos', 'record', RECORD_DEPT, []),
  perm('memo.create', 'Create memos', 'record', RECORD_DEPT, []),
  perm('memo.update', 'Edit memos', 'record', RECORD_DEPT, []),
  // Administration
  perm('admin.users.read', 'See users', 'onOff', ON_OFF_STAFF, []),
  perm(
    'admin.users.invite',
    'Invite users',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Invites new people into the company.',
  ),
  // A portal user sets only their own picture (PROD-U45).
  perm('profile.avatar.write', 'Set profile pictures', 'record', RECORD_NO_DEPT, ['own']),
  perm('admin.roles.read', 'See access settings', 'onOff', ON_OFF_STAFF, []),
  perm(
    'admin.roles.write',
    'Change access settings',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Only Founders can change access settings.',
  ),
  perm(
    'admin.settings.write',
    'Change company settings',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Edits company profile, tax, and numbering settings.',
  ),
  perm(
    'settings.finance.write',
    'Change tax, numbering, and terms settings',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Edits tax and numbering settings, number series, and the saved terms.',
  ),
  perm(
    'settings.fx_rate.write',
    'Change exchange rates',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Sets the exchange rates used to convert foreign-currency amounts.',
  ),
  perm(
    'audit.read',
    'Read the audit trail',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Views the full history of changes across the company.',
  ),
  perm(
    'email_delivery.read',
    'See the email delivery log',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Sees every email the company sent or failed to send, with its recipient and subject.',
  ),
  perm(
    'email_delivery.resend',
    'Resend failed emails',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Sends a failed or bounced email again from the delivery log.',
  ),
  // Portal access
  perm('portal.quotation.read', 'View company quotations in portal', 'portal', [], PORTAL_ONLY),
  perm('portal.quotation.respond', 'Respond to quotations in portal', 'portal', [], PORTAL_ONLY),
  perm(
    'portal.invoice.read',
    'View company invoices and milestones in portal',
    'portal',
    [],
    PORTAL_ONLY,
  ),
  perm('portal.payment.submit', 'Submit payment proof in portal', 'portal', [], PORTAL_ONLY),
  perm('portal.vendor.read', 'View purchase orders and bills in portal', 'portal', [], PORTAL_ONLY),
  perm('portal.vendor.submit', 'Submit bills in portal', 'portal', [], PORTAL_ONLY),
  perm('portal.project.read', 'View company projects in portal', 'portal', [], PORTAL_ONLY),
  perm('portal.project.comment', 'Comment on projects in portal', 'portal', [], PORTAL_ONLY),
  perm('portal.document.upload', 'Upload project files in portal', 'portal', [], PORTAL_ONLY),
  perm(
    'portal.change_request.submit',
    'Submit change requests in portal',
    'portal',
    [],
    PORTAL_ONLY,
  ),
  perm(
    'portal.change_request.approve',
    'Approve change requests in portal',
    'portal',
    [],
    PORTAL_ONLY,
    'Agrees for the customer to a change in what the project delivers, its price, or its dates.',
  ),
  perm(
    'portal.uat.sign_off',
    'Sign off acceptance testing in portal',
    'portal',
    [],
    PORTAL_ONLY,
    'Accepts delivered work on behalf of the customer, which can make a milestone ready to invoice.',
  ),
  perm(
    'portal.users.manage',
    "Manage their company's portal users",
    'portal',
    [],
    PORTAL_ONLY,
    'Invites and removes people from the same customer company only.',
  ),
  // Handovers
  perm('project.handover.read', 'See handovers', 'record', RECORD_NO_DEPT, []),
  perm('project.handover.write', 'Prepare handovers', 'record', RECORD_NO_DEPT, []),
  perm('project.handover.submit', 'Submit handovers to delivery', 'record', RECORD_NO_DEPT, []),
  perm(
    'project.handover.decide',
    'Accept or return handovers',
    'record',
    RECORD_NO_DEPT,
    [],
    'Accepting a handover creates the draft project.',
  ),
  // Projects
  perm('project.read', 'See projects', 'record', RECORD_NO_DEPT, []),
  perm(
    'project.create',
    'Create projects without a handover',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Starts a project by hand when no accepted handover exists. Every use is recorded.',
  ),
  perm(
    'project.write',
    'Plan and edit projects',
    'record',
    RECORD_NO_DEPT,
    [],
    'Anyone who holds this for a project can change its plan (name, dates and team), not only its project manager.',
  ),
  perm('project.activate', 'Start planned projects', 'record', RECORD_NO_DEPT, []),
  perm('project.hold', 'Put projects on hold and resume them', 'record', RECORD_NO_DEPT, []),
  perm(
    'project.reassign_pm',
    'Change the project manager',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Hands a project to another project manager.',
  ),
  perm('project.milestone.write', 'Edit milestones and deliverables', 'record', RECORD_NO_DEPT, []),
  perm(
    'project.close',
    'Complete projects',
    'record',
    RECORD_NO_DEPT,
    [],
    'Only possible once every closure checklist item is done or waived.',
  ),
  perm(
    'project.cost.read',
    'See project cost and margin',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Reveals internal labour cost, billable amounts, and the cost and margin impact of change requests on projects. Budget figures follow "See project budgets", not this switch.',
  ),
  // Project budgets
  perm('project.budget.read', 'See project budgets', 'record', RECORD_NO_DEPT, []),
  perm('project.budget.write', 'Draft project budgets', 'record', RECORD_NO_DEPT, []),
  perm(
    'project.budget.submit',
    'Submit project budgets for approval',
    'record',
    RECORD_NO_DEPT,
    [],
  ),
  // Project work
  perm('pm.work_item.read', 'See project tasks', 'record', RECORD_NO_DEPT, []),
  perm('pm.work_item.write', 'Create and edit project tasks', 'record', RECORD_NO_DEPT, []),
  perm('pm.work_item.assign', 'Assign project tasks', 'record', RECORD_NO_DEPT, []),
  perm('pm.work_item.progress', 'Update progress on tasks', 'record', RECORD_NO_DEPT, []),
  perm('pm.state.write', 'Edit task statuses', 'record', RECORD_NO_DEPT, []),
  perm('pm.label.write', 'Edit task labels', 'record', RECORD_NO_DEPT, []),
  perm('pm.cycle.write', 'Plan cycles', 'record', RECORD_NO_DEPT, []),
  perm('pm.view.write', 'Save shared task views', 'record', RECORD_NO_DEPT, []),
  // Timesheets and cost rates
  perm('timesheet.read', 'See timesheets', 'record', RECORD_DEPT, []),
  perm('timesheet.write', 'Record time', 'record', RECORD_NO_DEPT, []),
  perm('timesheet.submit', 'Submit time for approval', 'record', RECORD_NO_DEPT, []),
  perm(
    'timesheet.cost.read',
    'See the cost of recorded time',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Reveals the hourly cost of each person on their recorded time.',
  ),
  perm(
    'cost_rate.read',
    'See employee cost rates',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Reveals what each person costs the company per hour and per day.',
  ),
  perm(
    'cost_rate.write',
    'Set employee cost rates',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Changes the cost used for project budgets and profit from the chosen date.',
  ),
  // Change requests
  perm('change_request.read', 'See change requests', 'record', RECORD_NO_DEPT, []),
  perm('change_request.create', 'Raise change requests', 'record', RECORD_NO_DEPT, []),
  perm('change_request.assess', 'Assess change request impact', 'record', RECORD_NO_DEPT, []),
  perm(
    'change_request.submit',
    'Submit change requests for approval',
    'record',
    RECORD_NO_DEPT,
    [],
  ),
  perm(
    'change_request.apply',
    'Apply approved changes to sales orders',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Changes the sales order lines and totals of an approved change request.',
  ),
  // Acceptance testing
  perm('uat.read', 'See acceptance testing', 'record', RECORD_NO_DEPT, []),
  perm('uat.write', 'Prepare acceptance testing', 'record', RECORD_NO_DEPT, []),
  perm('uat.submit', 'Send acceptance testing to the customer', 'record', RECORD_NO_DEPT, []),
  perm(
    'uat.waiver.request',
    'Ask to waive critical acceptance findings',
    'record',
    RECORD_NO_DEPT,
    [],
    'An approved waiver lets the project close and the milestone be invoiced.',
  ),
  // P7 Platform (X-P10)
  perm('audit.export', 'Export the audit log', 'onOff', ON_OFF_STAFF, []),
  perm(
    'integrations.webhooks.read',
    'See webhooks and their deliveries',
    'onOff',
    ON_OFF_STAFF,
    [],
  ),
  perm(
    'integrations.webhooks.write',
    'Add, change, pause and delete webhooks',
    'onOff',
    ON_OFF_STAFF,
    [],
  ),
  perm('integrations.webhooks.replay', 'Send a webhook delivery again', 'onOff', ON_OFF_STAFF, []),
  perm(
    'integrations.connections.read',
    'See connections and their call log',
    'onOff',
    ON_OFF_STAFF,
    [],
  ),
  perm(
    'integrations.connections.write',
    'Add, test and disable connections; retry a failed call',
    'onOff',
    ON_OFF_STAFF,
    [],
  ),
  perm('integrations.api_clients.read', 'See API clients', 'onOff', ON_OFF_STAFF, []),
  perm(
    'integrations.api_clients.write',
    'Create and revoke API clients',
    'onOff',
    ON_OFF_STAFF,
    [],
  ),
  perm(
    'admin.alerts.write',
    'Change alert settings and send a test alert',
    'onOff',
    ON_OFF_STAFF,
    [],
  ),
  // Testing diagnostics (Founder-only by default; also requires deployment operator allowlist)
  perm('diagnostics.read', 'View testing diagnostics timeline', 'onOff', ON_OFF_STAFF, []),
  perm(
    'diagnostics.portal.read',
    'View customer and vendor portal diagnostics',
    'onOff',
    ON_OFF_STAFF,
    [],
  ),
  perm(
    'diagnostics.values.read',
    'View opted-in non-secret business field values in diagnostics',
    'onOff',
    ON_OFF_STAFF,
    [],
  ),
  perm('diagnostics.export', 'Export filtered testing diagnostics', 'onOff', ON_OFF_STAFF, []),
  perm(
    'diagnostics.manage',
    'Change testing diagnostics policy and kill switch',
    'onOff',
    ON_OFF_STAFF,
    [],
  ),
  // P7 People (H01)
  perm('employee.directory.read', 'See the staff directory', 'onOff', ON_OFF_STAFF, []),
  perm('employee.read', 'See employee records', 'record', RECORD_NO_DEPT, []),
  perm('employee.write', 'Create and edit employee records', 'onOff', ON_OFF_STAFF, []),
  perm('employee.personal.read', 'See personal details of employees', 'record', RECORD_NO_DEPT, []),
  perm(
    'employee.personal.write',
    'Edit personal details of employees',
    'record',
    RECORD_NO_DEPT,
    [],
  ),
  perm(
    'employee.identifier.read',
    'See identity numbers in full',
    'record',
    RECORD_NO_DEPT,
    [],
    'Reveals private data of other employees.',
  ),
  perm(
    'employee.bank.read',
    'See employee bank account numbers in full',
    'record',
    RECORD_NO_DEPT,
    [],
    'Reveals private data of other employees.',
  ),
  perm('employee.bank.write', 'Add and retire employee bank accounts', 'onOff', ON_OFF_STAFF, []),
  perm('employee.document.read', 'See employee documents', 'record', RECORD_NO_DEPT, []),
  perm(
    'employee.document.restricted.read',
    'See HR-only employee documents',
    'onOff',
    ON_OFF_STAFF,
    [],
    'Reveals private data of other employees.',
  ),
  perm('employee.document.write', 'Add and remove employee documents', 'onOff', ON_OFF_STAFF, []),
  perm(
    'people.structure.manage',
    'Manage positions and reporting lines',
    'onOff',
    ON_OFF_STAFF,
    [],
  ),
  perm('calendar.read', 'See working days and holidays', 'onOff', ON_OFF_STAFF, []),
  perm('calendar.manage', 'Manage weekends and holidays', 'onOff', ON_OFF_STAFF, []),
  perm('leave.read', 'See leave requests and balances', 'record', RECORD_NO_DEPT, []),
  perm(
    'leave.sensitive.read',
    'See private leave details',
    'record',
    RECORD_NO_DEPT,
    [],
    'Reveals private data of other employees.',
  ),
  perm('leave.request', 'Request leave', 'record', RECORD_NO_DEPT, []),
  perm('leave.balance.adjust', 'Adjust leave balances', 'onOff', ON_OFF_STAFF, []),
  perm('leave.config.manage', 'Manage leave types and leave years', 'onOff', ON_OFF_STAFF, []),
  perm('expense.read', 'See expense claims and advances', 'record', RECORD_NO_DEPT, []),
  perm('expense.claim', 'Claim expenses and request advances', 'record', RECORD_NO_DEPT, []),
  perm('expense.config.manage', 'Manage expense categories and limits', 'onOff', ON_OFF_STAFF, []),
  perm('expense.advance.recover', 'Recover unsettled advances', 'onOff', ON_OFF_STAFF, []),
  perm('attendance.read', 'See attendance records', 'record', RECORD_NO_DEPT, []),
  perm('attendance.checkin', 'Check in and out on the web', 'record', RECORD_NO_DEPT, []),
  perm('attendance.correct', 'Request attendance corrections', 'record', RECORD_NO_DEPT, []),
  perm(
    'attendance.location.read',
    'See check-in locations and photos',
    'record',
    RECORD_NO_DEPT,
    [],
    'Reveals private data of other employees.',
  ),
  perm('attendance.raw.read', 'See device punches and imports', 'onOff', ON_OFF_STAFF, []),
  perm('attendance.import', 'Import attendance files', 'onOff', ON_OFF_STAFF, []),
  perm(
    'attendance.config.manage',
    'Manage devices, shifts and check-in rules',
    'onOff',
    ON_OFF_STAFF,
    [],
  ),
  perm('attendance.period.lock', 'Lock attendance periods', 'onOff', ON_OFF_STAFF, []),
  perm('performance.read', 'See performance reviews', 'record', RECORD_NO_DEPT, []),
  perm('performance.respond', 'Write own review parts', 'record', RECORD_NO_DEPT, []),
  perm('performance.manage', 'Run review cycles', 'onOff', ON_OFF_STAFF, []),
  perm('payroll_input.read', 'See payroll inputs', 'onOff', ON_OFF_STAFF, []),
  perm('payroll_input.prepare', 'Prepare payroll inputs', 'onOff', ON_OFF_STAFF, []),
  perm('payroll_input.lock', 'Lock payroll inputs', 'onOff', ON_OFF_STAFF, []),
  perm('payroll_input.manual.approve', 'Approve manual payroll inputs', 'onOff', ON_OFF_STAFF, []),
  perm('people.retention.manage', 'Set how long private data is kept', 'onOff', ON_OFF_STAFF, []),
  // P7 Finance (F00, names/finance/keys.md 1a). Every key is a switch at Everything except own payslips.
  perm('gl.account.read', 'See the chart of accounts', 'onOff', ON_OFF_STAFF, []),
  perm('gl.account.write', 'Change the chart of accounts', 'onOff', ON_OFF_STAFF, []),
  perm('gl.rules.write', 'Change posting rules', 'onOff', ON_OFF_STAFF, []),
  perm('gl.journal.read', 'See journals and account ledgers', 'onOff', ON_OFF_STAFF, []),
  perm('gl.report.read', 'See the trial balance and statements', 'onOff', ON_OFF_STAFF, []),
  perm('gl.journal.prepare', 'Prepare manual journals', 'onOff', ON_OFF_STAFF, []),
  perm('gl.books.manage', 'Start, rebuild and check the books', 'onOff', ON_OFF_STAFF, []),
  perm('gl.exception.resolve', 'Retry or ignore posting exceptions', 'onOff', ON_OFF_STAFF, []),
  perm('gl.books.open', 'Open the books', 'onOff', ON_OFF_STAFF, []),
  perm('gl.period.close', 'Close and reopen accounting periods', 'onOff', ON_OFF_STAFF, []),
  perm('gl.period.post_soft_closed', 'Post into a soft-closed period', 'onOff', ON_OFF_STAFF, []),
  perm('ap.read', 'See payables aging', 'onOff', ON_OFF_STAFF, []),
  perm('payables.payout.record', 'Record payments made', 'onOff', ON_OFF_STAFF, []),
  perm('payables.payout.confirm', 'Confirm payments made', 'onOff', ON_OFF_STAFF, []),
  perm('bank.read', 'See bank and cash accounts', 'onOff', ON_OFF_STAFF, []),
  perm('bank.entry.record', 'Record bank entries', 'onOff', ON_OFF_STAFF, []),
  perm('bank.entry.confirm', 'Confirm bank entries', 'onOff', ON_OFF_STAFF, []),
  perm('bank.statement.import', 'Import bank statements', 'onOff', ON_OFF_STAFF, []),
  perm('bank.reconcile', 'Reconcile bank accounts', 'onOff', ON_OFF_STAFF, []),
  perm('tax.register.read', 'See TDS registers and VAT returns', 'onOff', ON_OFF_STAFF, []),
  perm('tax.return.prepare', 'Prepare VAT returns', 'onOff', ON_OFF_STAFF, []),
  perm('tax.return.file', 'File VAT returns and record tax payments', 'onOff', ON_OFF_STAFF, []),
  perm('fx.revalue', 'Run currency revaluation', 'onOff', ON_OFF_STAFF, []),
  perm('asset.read', 'See fixed assets', 'onOff', ON_OFF_STAFF, []),
  perm('asset.write', 'Add and change fixed assets', 'onOff', ON_OFF_STAFF, []),
  perm('asset.depreciate', 'Run depreciation', 'onOff', ON_OFF_STAFF, []),
  perm('payroll.config.write', 'Change payroll components and tables', 'onOff', ON_OFF_STAFF, []),
  perm('payroll.salary.read', 'See salaries', 'onOff', ON_OFF_STAFF, []),
  perm('payroll.salary.write', 'Change salaries', 'onOff', ON_OFF_STAFF, []),
  perm('payroll.run.read', 'See payroll runs', 'onOff', ON_OFF_STAFF, []),
  perm('payroll.run.prepare', 'Prepare payroll runs', 'onOff', ON_OFF_STAFF, []),
  perm('payroll.payslip.publish', 'Publish payslips', 'onOff', ON_OFF_STAFF, []),
  perm('payroll.payslip.read', 'See own payslips', 'record', RECORD_OWN_ONLY, []),
  perm('payroll.report.read', 'See payroll reports', 'onOff', ON_OFF_STAFF, []),
  perm(
    'payroll.payout.read',
    'See salary payments and payroll bank accounts',
    'onOff',
    ON_OFF_STAFF,
    [],
  ),
  // Commercial P7 (C00, names/commercial/keys.md section 1)
  perm('comments.moderate', "Remove other people's comments", 'onOff', ON_OFF_STAFF, []),
  perm('reports.commercial.read', 'See sales reports', 'record', RECORD_DEPT, []),
  perm('reports.export', 'Export reports to CSV', 'onOff', ON_OFF_STAFF, []),
  perm('templates.manage', 'Manage document templates', 'onOff', ON_OFF_STAFF, []),
  perm('contract.read', 'See contracts', 'record', RECORD_DEPT, []),
  perm('contract.draft', 'Create and edit contracts', 'record', RECORD_DEPT, []),
  perm('contract.submit', 'Submit contracts for approval', 'record', RECORD_DEPT, []),
  perm('contract.send', 'Send contracts for signature', 'record', RECORD_DEPT, []),
  perm('contract.sign', 'Sign contracts for the company', 'onOff', ON_OFF_STAFF, []),
  perm('contract.terminate', 'End contracts early', 'onOff', ON_OFF_STAFF, []),
  perm('portal.contract.read', 'View company contracts in portal', 'portal', [], PORTAL_ONLY),
  perm('portal.contract.sign', 'Sign company contracts in portal', 'portal', [], PORTAL_ONLY),
  perm('project.billing_rates.manage', 'Manage project billing rates', 'onOff', ON_OFF_STAFF, []),
  perm('receivables.hold.manage', 'Put invoices on hold', 'onOff', ON_OFF_STAFF, []),
  perm('receivables.reminder.send', 'Send payment reminders', 'onOff', ON_OFF_STAFF, []),
];

export const PERMISSION_BY_KEY: ReadonlyMap<Permission, AccessPermissionInfo> = new Map(
  ACCESS_PERMISSION_CATALOGUE.map((p) => [p.key, p]),
);

export interface MakerCheckerConflictDef extends AccessConflictRule {
  actionText: string;
  noun: string;
}

/** Maker-and-checker pairs checked by warning W4 (spec 8.1). */
export const MAKER_CHECKER_CONFLICTS: readonly MakerCheckerConflictDef[] = [
  {
    permissions: ['invoice.submit', 'invoice.issue'],
    message: 'Submitting and issuing invoices are normally kept separate.',
    actionText: 'submit and issue an invoice',
    noun: 'invoice',
  },
  {
    permissions: ['payment.record', 'payment.verify'],
    message: 'Recording and verifying payments are normally kept separate.',
    actionText: 'record and verify a payment',
    noun: 'payment',
  },
  {
    permissions: ['vendor.bank.propose', 'vendor.bank.verify'],
    message: 'Proposing and verifying vendor bank accounts are normally kept separate.',
    actionText: 'propose and verify a vendor bank account',
    noun: 'bank account',
  },
  {
    permissions: ['payables.bill.enter', 'payables.payment.request'],
    message: 'Entering vendor bills and requesting payments are normally kept separate.',
    actionText: 'enter a bill and request its payment',
    noun: 'bill',
  },
  // P7 Finance (F00).
  {
    permissions: ['payables.payout.record', 'payables.payout.confirm'],
    message: 'Recording and confirming payments made are normally kept separate.',
    actionText: 'record and confirm a payment made',
    noun: 'payment',
  },
  {
    permissions: ['bank.entry.record', 'bank.entry.confirm'],
    message: 'Recording and confirming bank entries are normally kept separate.',
    actionText: 'record and confirm a bank entry',
    noun: 'bank entry',
  },
  {
    permissions: ['payroll.run.prepare', 'payroll.payslip.publish'],
    message: 'Preparing a payroll run and publishing its payslips are normally kept separate.',
    actionText: 'prepare a run and publish its payslips',
    noun: 'payroll run',
  },
  {
    permissions: ['inventory.count.enter', 'inventory.count.manage'],
    message: 'Entering and reviewing stock counts are normally kept separate.',
    actionText: 'enter and review a stock count',
    noun: 'stock count',
  },
];

export const ACCESS_CONFLICTS: readonly AccessConflictRule[] = MAKER_CHECKER_CONFLICTS.map(
  ({ permissions, message }) => ({ permissions, message }),
);

/** Administration permissions that trigger W3 (`confirm`) when newly given to a non-Founder role. */
export const ADMIN_CONFIRM_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
  'admin.users.invite',
  'admin.settings.write',
  'settings.finance.write',
  'settings.fx_rate.write',
  'audit.read',
  'email_delivery.read',
  'email_delivery.resend',
  'audit.export',
  'integrations.webhooks.read',
  'integrations.webhooks.write',
  'integrations.webhooks.replay',
  'integrations.connections.read',
  'integrations.connections.write',
  'integrations.api_clients.read',
  'integrations.api_clients.write',
  'admin.alerts.write',
  'diagnostics.read',
  'diagnostics.portal.read',
  'diagnostics.values.read',
  'diagnostics.export',
  'diagnostics.manage',
]);

/** Reach rank in strict order per Review R1 (`null < assigned < own < department < all`). */
export const REACH_RANK: Readonly<Record<AccessScope, number>> = {
  assigned: 1,
  own: 2,
  customer_org: 2,
  department: 3,
  all: 4,
};

export function reachRank(scope: AccessScope | null): number {
  return scope === null ? 0 : REACH_RANK[scope];
}

/** Plain-language label for a reach (spec 3.2; never uses the word "scope"). */
export function reachLabel(
  scope: AccessScope | null,
  kind: AccessPermissionInfo['kind'] = 'record',
): string {
  if (scope === null) return kind === 'onOff' ? 'Off' : 'Nothing';
  if (kind === 'onOff') return 'On';
  switch (scope) {
    case 'assigned':
      return 'Only work given to them';
    case 'own':
      return 'Their own';
    case 'department':
      return 'Their department';
    case 'customer_org':
      return 'Their company only';
    case 'all':
      return 'Everything';
  }
}

export function roleLabel(role: RoleKey): string {
  return ROLE_BY_KEY.get(role)?.label ?? role;
}

export function permissionLabel(permission: Permission): string {
  return PERMISSION_BY_KEY.get(permission)?.label ?? permission;
}

export function staffAssignmentRuleLabel(rule: StaffAssignmentRule): string {
  switch (rule) {
    case 'self_and_peers':
      return 'Themselves and same-level colleagues in their department';
    case 'self_only':
      return 'Only themselves';
    case 'any_at_or_below':
      return 'Anyone in their department at or below their level';
  }
}

export function managerAssignmentRuleLabel(rule: ManagerAssignmentRule): string {
  switch (rule) {
    case 'any_at_or_below':
      return 'Anyone in their department at or below their level';
    case 'self_and_staff':
      return 'Only themselves and people below their level';
  }
}

/** Default scope for a (role, permission) pair from DEFAULT_ROLE_PERMISSIONS, or null if absent. */
export function defaultScopeFor(role: RoleKey, permission: Permission): AccessScope | null {
  return DEFAULT_ROLE_PERMISSIONS[role][permission] ?? null;
}

/** Whether `scope` is permitted for `(role, permission)` under the catalogue rules. */
export function isScopeAllowedForRole(
  role: RoleKey,
  permission: Permission,
  scope: AccessScope | null,
): boolean {
  if (scope === null) return true;
  const roleInfo = ROLE_BY_KEY.get(role);
  const permInfo = PERMISSION_BY_KEY.get(permission);
  if (!roleInfo || !permInfo) return false;
  if (roleInfo.kind === 'founder') return scope === 'all';
  const allowed = roleInfo.kind === 'portal' ? permInfo.scopesFor.portal : permInfo.scopesFor.staff;
  return allowed.includes(scope);
}

// --- P5 approval workflows (US-208, US-211, US-214, US-215; D-P5-09, D-P5-11, D-P5-12; AD8) ---
//
// The specs migrations 0224 and 0227 (timesheet_entry) seed, one workflow per document type with
// `key === documentType` (as 0181 does for po_vendor_change). The NPR bands are rules inside each spec, not separate
// workflows. When the Founder raised the request and it is above NPR 1,000,000, a second Management approval
// replaces the Founder (AD8, the P4 pattern of PR_COMMITMENT_WORKFLOW_SPEC), so the Founder never approves their own
// request and the request never deadlocks; `distinctApprovers` keeps the two Management steps on two different
// people. Callers pass `amountNpr` as an unsigned NPR magnitude (a change request descope passes its magnitude; see
// changeRequestApprovalFacts) and `requesterIsFounder`. The migrations and tools/seed-zitadel copy these word for word: the procurement
// workflow-seed-parity test pins the seed's copies to P5_WORKFLOW_SEEDS, and the seed's p5-migration-parity test pins
// 0224's and 0227's copies to the seed's.

export const PROJECT_BUDGET_DOCUMENT_TYPE = 'project_budget';
export const CHANGE_REQUEST_DOCUMENT_TYPE = 'change_request';
export const UAT_WAIVER_DOCUMENT_TYPE = 'uat_waiver';
export const PROJECT_CANCELLATION_DOCUMENT_TYPE = 'project_cancellation';
export const TIMESHEET_ENTRY_DOCUMENT_TYPE = 'timesheet_entry';
// P7 People (H01; plan names/people/keys.md section 8). Each subject file imports these; none declares them again.
export const LEAVE_REQUEST_DOCUMENT_TYPE = 'leave_request';
export const ATTENDANCE_CORRECTION_DOCUMENT_TYPE = 'attendance_correction';
export const EXPENSE_CLAIM_DOCUMENT_TYPE = 'expense_claim';
export const TRAVEL_ADVANCE_DOCUMENT_TYPE = 'travel_advance';
export const PAYROLL_PERIOD_REOPEN_DOCUMENT_TYPE = 'payroll_period_reopen';

const MANAGEMENT_ABOVE = P5_MANAGEMENT_THRESHOLD_NPR;
const FOUNDER_ABOVE = P5_FOUNDER_THRESHOLD_NPR;

/** The AD8 pair above NPR 1,000,000: the Founder approves, unless the Founder raised it; then a second Management. */
function founderOrSecondManagement(
  noun: string,
  subject: string,
  raised: string,
): WorkflowSpec['rules'] {
  return [
    {
      id: 'founder',
      when: {
        all: [
          { field: 'amountNpr', op: 'gt', value: FOUNDER_ABOVE },
          { field: 'requesterIsFounder', op: 'eq', value: false },
        ],
      },
      add: {
        id: 'founder',
        kind: 'role',
        role: 'founder',
        reason: `Founder approval because the ${noun} exceeds NPR 1,000,000.00`,
      },
      position: 'end',
      reason: `${subject} of NPR {amountNpr} is above NPR 1,000,000.00`,
    },
    {
      id: 'management_second',
      when: {
        all: [
          { field: 'amountNpr', op: 'gt', value: FOUNDER_ABOVE },
          { field: 'requesterIsFounder', op: 'eq', value: true },
        ],
      },
      add: {
        id: 'management_second',
        kind: 'role',
        role: 'management',
        reason: `A second Management approval replaces the Founder, who ${raised} (AD8)`,
      },
      position: 'end',
      reason: `The Founder ${raised}, of NPR {amountNpr}, above NPR 1,000,000.00`,
    },
  ];
}

/**
 * D-P5-09: Management approves every project budget and budget revision; the Founder too above NPR 1,000,000
 * equivalent. Facts: ProjectBudgetApprovalFacts (`amountNpr` is the version's NPR total).
 */
export const PROJECT_BUDGET_WORKFLOW_SPEC: WorkflowSpec = {
  documentType: PROJECT_BUDGET_DOCUMENT_TYPE,
  steps: [
    {
      id: 'management',
      kind: 'role',
      role: 'management',
      reason: 'Base route: Management approves every project budget and budget revision',
    },
  ],
  rules: founderOrSecondManagement('project budget', 'Project budget', 'raised this budget'),
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/**
 * US-214, D-P5-08: the internal commercial approval of a change request, before the customer's decision. Base route
 * Finance (it changes the sales order and the payment schedule); Management above NPR 100,000; the Founder above NPR
 * 1,000,000. The band is on the MAGNITUDE of the NPR equivalent, so a descope routes like an addition
 * (carry-forward 2). Facts: ChangeRequestApprovalFacts.
 */
export const CHANGE_REQUEST_WORKFLOW_SPEC: WorkflowSpec = {
  documentType: CHANGE_REQUEST_DOCUMENT_TYPE,
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Base route: Finance checks the commercial impact of the change request',
    },
  ],
  rules: [
    {
      id: 'management',
      when: { field: 'amountNpr', op: 'gt', value: MANAGEMENT_ABOVE },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason: 'Management approval because the change request exceeds NPR 100,000.00',
      },
      position: 'end',
      reason: 'Change request of NPR {amountNpr} is above NPR 100,000.00',
    },
    ...founderOrSecondManagement('change request', 'Change request', 'raised this change request'),
  ],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'management' } },
};

/**
 * D-P5-12: waiving open critical UAT observations. Management approves; the Founder too above NPR 1,000,000 of
 * project contract value. Migration 0302 republished the seeded route with these labels. An approved waiver
 * unblocks both closure and billing. Facts: UatWaiverApprovalFacts.
 */
export const UAT_WAIVER_WORKFLOW_SPEC: WorkflowSpec = {
  documentType: UAT_WAIVER_DOCUMENT_TYPE,
  steps: [
    {
      id: 'management',
      kind: 'role',
      role: 'management',
      reason: 'Base route: Management decides whether open critical findings may be waived',
    },
  ],
  rules: founderOrSecondManagement('project value', 'Project value', 'asked for this waiver'),
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/**
 * P5-U3: cancelling a project (draft, planned, active, on hold or awaiting the customer). Management approves every
 * cancellation, at any amount, so there are no rules; migration 0226 seeds it (not 0224). Facts: projectId,
 * requesterIsFounder.
 */
export const PROJECT_CANCELLATION_WORKFLOW_SPEC: WorkflowSpec = {
  documentType: PROJECT_CANCELLATION_DOCUMENT_TYPE,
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
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'founder' } },
};

/**
 * D-P5-11: per entry, the line manager (the head of the employee's department, from the `departmentId` fact) and
 * then the project's Project Manager (the `projectManagerUserId` fact), two different people, neither the employee.
 * A stage whose person is missing, is the employee, or (for the Project Manager) already approved stage 1 falls back
 * to the Operations Head, then Management. Facts: TimesheetApprovalFacts. Seeded by migration 0227, not 0224.
 */
export const TIMESHEET_ENTRY_WORKFLOW_SPEC: WorkflowSpec = {
  documentType: TIMESHEET_ENTRY_DOCUMENT_TYPE,
  steps: [
    {
      id: 'line_manager',
      kind: 'department_head',
      fallbackRoles: ['operations_head', 'management'],
      reason: "Line manager approval: the head of the employee's department",
    },
    {
      id: 'project_manager',
      kind: 'fact_user',
      fact: 'projectManagerUserId',
      fallbackRoles: ['operations_head', 'management'],
      reason: 'Project Manager approval of time logged on the project',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'operations_head' } },
};

/** One P5 workflow a migration seeds per entity: definition key and name, and the v1 spec it publishes. */
export interface P5WorkflowSeed {
  key: string;
  name: string;
  spec: WorkflowSpec;
}

/**
 * The P5 workflows, in order: 0224 seeds the first three, 0226 project_cancellation and 0227 the timesheet one, for
 * entities that existed before; tools/seed-zitadel seeds all five for new ones (its parity tests pin the copies to
 * these).
 */
export const P5_WORKFLOW_SEEDS: readonly P5WorkflowSeed[] = [
  { key: PROJECT_BUDGET_DOCUMENT_TYPE, name: 'Project budget', spec: PROJECT_BUDGET_WORKFLOW_SPEC },
  { key: CHANGE_REQUEST_DOCUMENT_TYPE, name: 'Change request', spec: CHANGE_REQUEST_WORKFLOW_SPEC },
  {
    key: UAT_WAIVER_DOCUMENT_TYPE,
    name: 'Acceptance testing waiver',
    spec: UAT_WAIVER_WORKFLOW_SPEC,
  },
  {
    key: PROJECT_CANCELLATION_DOCUMENT_TYPE,
    name: 'Project cancellation',
    spec: PROJECT_CANCELLATION_WORKFLOW_SPEC,
  },
  {
    key: TIMESHEET_ENTRY_DOCUMENT_TYPE,
    name: 'Timesheet entry',
    spec: TIMESHEET_ENTRY_WORKFLOW_SPEC,
  },
];

/**
 * P7 People: the first step of every People route. The approver is the employee's line manager from the reporting
 * line (the `lineManagerUserId` fact, H03); with none, or when it is an SoD person, the Operations Head, then
 * Management.
 */
export const PEOPLE_LINE_MANAGER_STEP: StepSpec = {
  id: 'line_manager',
  kind: 'fact_user',
  fact: 'lineManagerUserId',
  fallbackRoles: ['operations_head', 'management'],
  reason: 'Line manager approval',
};

const PEOPLE_SLA: WorkflowSpec['sla'] = {
  remindAfterHours: 24,
  escalateAfterHours: 72,
  escalateTo: { role: 'management' },
};

/** Leave request (H12, migration 0436). Facts: lineManagerUserId, days, paid. */
export const LEAVE_REQUEST_WORKFLOW_SPEC: WorkflowSpec = {
  documentType: LEAVE_REQUEST_DOCUMENT_TYPE,
  steps: [
    PEOPLE_LINE_MANAGER_STEP,
    { id: 'hr', kind: 'role', role: 'hr', reason: 'HR checks the balance and the leave rules' },
  ],
  rules: [],
  distinctApprovers: false,
  sla: PEOPLE_SLA,
};

/** Attendance correction (H22, migration 0466). Facts: lineManagerUserId, lockedPeriod. */
export const ATTENDANCE_CORRECTION_WORKFLOW_SPEC: WorkflowSpec = {
  documentType: ATTENDANCE_CORRECTION_DOCUMENT_TYPE,
  steps: [
    PEOPLE_LINE_MANAGER_STEP,
    { id: 'hr', kind: 'role', role: 'hr', reason: 'HR applies the correction' },
  ],
  rules: [
    {
      id: 'management',
      when: { field: 'lockedPeriod', op: 'eq', value: true },
      add: {
        id: 'management',
        kind: 'role',
        role: 'management',
        reason: 'Management approval because the attendance period is locked',
      },
      position: 'end',
      reason: 'The correction is for a locked attendance period',
    },
  ],
  distinctApprovers: false,
  sla: PEOPLE_SLA,
};

/** The two band rules shared by expense claims and travel advances. Facts: band (bandFor), overPolicy. */
const PEOPLE_EXPENSE_BAND_RULES: WorkflowSpec['rules'] = [
  {
    id: 'management',
    when: {
      any: [
        { field: 'band', op: 'in', value: ['management', 'founder'] },
        { field: 'overPolicy', op: 'eq', value: true },
      ],
    },
    add: {
      id: 'management',
      kind: 'role',
      role: 'management',
      reason:
        'Management approval because the amount is above the Management band or over a policy limit',
    },
    position: 'end',
    reason: 'NPR {amountNpr} is above the Management band, or a line is over a policy limit',
  },
  {
    id: 'founder',
    when: { field: 'band', op: 'eq', value: 'founder' },
    add: {
      id: 'founder',
      kind: 'role',
      role: 'founder',
      reason: 'Founder approval because the amount is above the Founder band',
    },
    position: 'end',
    reason: 'NPR {amountNpr} is above the Founder band',
  },
];

/** Expense claim (H15, migration 0441). Facts: lineManagerUserId, amountNpr, band, overPolicy. */
export const EXPENSE_CLAIM_WORKFLOW_SPEC: WorkflowSpec = {
  documentType: EXPENSE_CLAIM_DOCUMENT_TYPE,
  steps: [
    PEOPLE_LINE_MANAGER_STEP,
    {
      id: 'accountant',
      kind: 'role',
      role: 'accountant',
      reason: 'The Accountant checks the receipts',
    },
    { id: 'finance', kind: 'role', role: 'finance', reason: 'Finance accepts the payable' },
  ],
  rules: PEOPLE_EXPENSE_BAND_RULES,
  distinctApprovers: true,
  sla: PEOPLE_SLA,
};

/** Travel advance (H16, migration 0451). Facts: lineManagerUserId, amountNpr, band, overPolicy. */
export const TRAVEL_ADVANCE_WORKFLOW_SPEC: WorkflowSpec = {
  documentType: TRAVEL_ADVANCE_DOCUMENT_TYPE,
  steps: [
    PEOPLE_LINE_MANAGER_STEP,
    {
      id: 'accountant',
      kind: 'role',
      role: 'accountant',
      reason: 'The Accountant checks the request',
    },
    { id: 'finance', kind: 'role', role: 'finance', reason: 'Finance accepts the advance' },
  ],
  rules: PEOPLE_EXPENSE_BAND_RULES,
  distinctApprovers: true,
  sla: PEOPLE_SLA,
};

/** Payroll period reopening (H22, migration 0466). Fact: scope. */
export const PAYROLL_PERIOD_REOPEN_WORKFLOW_SPEC: WorkflowSpec = {
  documentType: PAYROLL_PERIOD_REOPEN_DOCUMENT_TYPE,
  steps: [
    {
      id: 'finance',
      kind: 'role',
      role: 'finance',
      reason: 'Finance confirms the payroll run has not used the register',
    },
    {
      id: 'management',
      kind: 'role',
      role: 'management',
      reason: 'Management approves reopening a locked period',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: PEOPLE_SLA,
};

/**
 * Version 2 of the timesheet route (H08, migration 0415, only where the published spec still equals version 1):
 * stage 1 is the employee's line manager from the reporting line instead of the department head.
 */
export const TIMESHEET_ENTRY_WORKFLOW_SPEC_V2: WorkflowSpec = {
  documentType: TIMESHEET_ENTRY_DOCUMENT_TYPE,
  steps: [
    {
      id: 'line_manager',
      kind: 'fact_user',
      fact: 'lineManagerUserId',
      fallbackRoles: ['operations_head', 'management'],
      reason: 'Line manager approval: the reporting line of the employee',
    },
    {
      id: 'project_manager',
      kind: 'fact_user',
      fact: 'projectManagerUserId',
      fallbackRoles: ['operations_head', 'management'],
      reason: 'Project Manager approval of time logged on the project',
    },
  ],
  rules: [],
  distinctApprovers: true,
  sla: { remindAfterHours: 24, escalateAfterHours: 72, escalateTo: { role: 'operations_head' } },
};

/** The People workflows a migration seeds per entity (each published by the unit named on its spec). */
export const P7_PEOPLE_WORKFLOW_SEEDS: readonly P5WorkflowSeed[] = [
  { key: LEAVE_REQUEST_DOCUMENT_TYPE, name: 'Leave request', spec: LEAVE_REQUEST_WORKFLOW_SPEC },
  {
    key: ATTENDANCE_CORRECTION_DOCUMENT_TYPE,
    name: 'Attendance correction',
    spec: ATTENDANCE_CORRECTION_WORKFLOW_SPEC,
  },
  { key: EXPENSE_CLAIM_DOCUMENT_TYPE, name: 'Expense claim', spec: EXPENSE_CLAIM_WORKFLOW_SPEC },
  { key: TRAVEL_ADVANCE_DOCUMENT_TYPE, name: 'Travel advance', spec: TRAVEL_ADVANCE_WORKFLOW_SPEC },
  {
    key: PAYROLL_PERIOD_REOPEN_DOCUMENT_TYPE,
    name: 'Payroll period reopening',
    spec: PAYROLL_PERIOD_REOPEN_WORKFLOW_SPEC,
  },
];

/** P5 workflows that cannot be seeded yet, and why. None since 0227. */
export const P5_WORKFLOWS_PENDING: readonly { key: string; blockedBy: string }[] = [];
