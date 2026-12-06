// Who may read and change which admin setting (F1-Q48). One place for the whole map, because one @Can names one
// permission and these routes accept any of several. The routes carry @AnyAuthenticated and call these checks
// before reading or writing anything.
//
// - FX rates: Finance (settings.fx_rate.write).
// - tax.*, numbering.*, gl.*, payables.bank_file_format_confirmed, the number series and the Terms page (term
//   presets and the reset to the default term sets, stored as quotation.term_presets): Finance and Accountant
//   (settings.finance.write).
// - receivables.* and billing.* (Commercial): Finance and Accountant (settings.finance.write).
// - the outbound.* switches: admin.settings.write only (card A-19).
// - Everything else, including currency.enabled and fx.max_rate_age_days: admin.settings.write (the Founder).
// - People keys (P7): people.retention.* people.retention.manage; people.attendance.* attendance.config.manage; expense.* expense.config.manage; people.leave.year_basis leave.config.manage; people.performance.auto_finalise_days performance.manage.
// - alerts.*: nobody here; Settings > Alerts has its own routes (admin.alerts.write).
// admin.settings.write is accepted everywhere.
import type { Permission, SettingKey } from '@bos/contracts';
import { ForbiddenException } from '@nestjs/common';

import { can } from '../authz/can';
import { principal } from '../authz/principal';

const ADMIN: Permission = 'admin.settings.write';

/** Who may read and add exchange rates. */
export const FX_RATE_EDITORS: readonly Permission[] = ['settings.fx_rate.write', ADMIN];

/** Who may change the finance keys, the number series and the Terms page. */
export const FINANCE_SETTINGS_EDITORS: readonly Permission[] = ['settings.finance.write', ADMIN];

/** Who may change every other setting. */
export const ADMIN_SETTINGS_EDITORS: readonly Permission[] = [ADMIN];

/** P7 People (H01): who may change the People retention periods. */
export const PEOPLE_RETENTION_SETTINGS_EDITORS: readonly Permission[] = [
  'people.retention.manage',
  ADMIN,
];

/** P7 People (H01): who may change the check-in policy and consent text. */
export const ATTENDANCE_SETTINGS_EDITORS: readonly Permission[] = [
  'attendance.config.manage',
  ADMIN,
];

/** P7 People (H01): who may change the expense bands and advance rules. */
export const EXPENSE_SETTINGS_EDITORS: readonly Permission[] = ['expense.config.manage', ADMIN];

/** P7 People (H01): who may change the leave year basis. */
export const LEAVE_SETTINGS_EDITORS: readonly Permission[] = ['leave.config.manage', ADMIN];

/** P7 People (H01): who may change when released reviews are finalised. */
export const PERFORMANCE_SETTINGS_EDITORS: readonly Permission[] = ['performance.manage', ADMIN];

/** Key prefixes (ending in '.') and exact keys open to more than the admin. A key matching none is admin only. */
const KEY_PREFIX_EDITORS: ReadonlyArray<readonly [prefix: string, editors: readonly Permission[]]> =
  [
    ['tax.', FINANCE_SETTINGS_EDITORS],
    ['numbering.', FINANCE_SETTINGS_EDITORS],
    ['gl.', FINANCE_SETTINGS_EDITORS],
    ['people.retention.', PEOPLE_RETENTION_SETTINGS_EDITORS],
    ['people.attendance.', ATTENDANCE_SETTINGS_EDITORS],
    ['expense.', EXPENSE_SETTINGS_EDITORS],
    ['receivables.', FINANCE_SETTINGS_EDITORS],
    ['billing.', FINANCE_SETTINGS_EDITORS],
  ];
const KEY_EDITORS: Readonly<Partial<Record<SettingKey, readonly Permission[]>>> = {
  'quotation.term_presets': FINANCE_SETTINGS_EDITORS,
  'payables.bank_file_format_confirmed': FINANCE_SETTINGS_EDITORS,
  'people.leave.year_basis': LEAVE_SETTINGS_EDITORS,
  'people.performance.auto_finalise_days': PERFORMANCE_SETTINGS_EDITORS,
  // Outbound switches (card A-19): only admin.settings.write turns on a message to customers, until Kuu names who may.
  'outbound.payment_reminders': ADMIN_SETTINGS_EDITORS,
  'outbound.payment_notices': ADMIN_SETTINGS_EDITORS,
  'outbound.customer_statement': ADMIN_SETTINGS_EDITORS,
  'outbound.contract_signing': ADMIN_SETTINGS_EDITORS,
  // Nobody: the alert settings move only through /v1/admin/alerts (admin.alerts.write), which seals the webhook
  // and never returns it. The generic route would hand back the sealed text and store an unchecked address.
  'alerts.discord_webhook': [],
  'alerts.bot_name': [],
  'alerts.muted_rules': [],
  'alerts.bot_avatar_url': [],
};

/** Anyone who may edit at least one setting key through GET/PUT settings/:key. */
export const ANY_SETTING_EDITORS: readonly Permission[] = [
  ...new Set([
    ...ADMIN_SETTINGS_EDITORS,
    ...FINANCE_SETTINGS_EDITORS,
    ...PEOPLE_RETENTION_SETTINGS_EDITORS,
    ...ATTENDANCE_SETTINGS_EDITORS,
    ...EXPENSE_SETTINGS_EDITORS,
    ...LEAVE_SETTINGS_EDITORS,
    ...PERFORMANCE_SETTINGS_EDITORS,
  ]),
];

/** The permissions any one of which lets a caller read and change `key`. */
export function settingEditors(key: SettingKey): readonly Permission[] {
  const exact = KEY_EDITORS[key];
  if (exact) return exact;
  const byPrefix = KEY_PREFIX_EDITORS.find(([prefix]) => key.startsWith(prefix));
  return byPrefix ? byPrefix[1] : ADMIN_SETTINGS_EDITORS;
}

/** True when the current principal is active staff holding at least one of `actions`. */
export function holdsAnyOf(actions: readonly Permission[]): boolean {
  const caller = principal();
  if (caller.orgKind !== 'staff') return false;
  return actions.some((action) => can(caller, action).allowed);
}

/**
 * Returns when the current principal is active staff holding one of `actions`; else 403 with the same body
 * AuthzService.assert sends (`inactive_user` for an inactive caller, `no_permission` otherwise).
 */
export function assertAnyOf(actions: readonly Permission[]): void {
  if (holdsAnyOf(actions)) return;
  throw new ForbiddenException({
    code: 'forbidden',
    message: 'Forbidden',
    reason: principal().status === 'active' ? 'no_permission' : 'inactive_user',
  });
}
