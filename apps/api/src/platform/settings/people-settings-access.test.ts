// Who may save the People settings (P7, H01): HR's and Finance's own keys open to their config permission, every key
// still open to admin.settings.write, and no People key stored once per tenant. Pure, no database.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/settings/people-settings-access.test.ts
import type { Permission, SettingKey } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import type { Db } from '../db/db.module';
import { ANY_SETTING_EDITORS, settingEditors } from './settings-access';
import { settingScope } from './tenant-wide-settings';

const PEOPLE_KEYS: readonly SettingKey[] = [
  'people.leave.year_basis',
  'people.attendance.checkin_policy',
  'people.attendance.consent_text',
  'people.retention.checkin_photo',
  'people.retention.checkin_location',
  'people.retention.raw_punches',
  'people.retention.leave_evidence',
  'people.retention.employee_file',
  'people.retention.performance_reviews',
  'people.performance.auto_finalise_days',
  'expense.band.management_npr',
  'expense.band.founder_npr',
  'expense.advance.settlement_days',
  'expense.advance.write_off_enabled',
];

describe('People settings editors (P7, H01)', () => {
  it.each<[SettingKey, Permission[]]>([
    ['people.retention.checkin_photo', ['people.retention.manage', 'admin.settings.write']],
    ['people.attendance.consent_text', ['attendance.config.manage', 'admin.settings.write']],
    ['expense.band.founder_npr', ['expense.config.manage', 'admin.settings.write']],
    ['people.leave.year_basis', ['leave.config.manage', 'admin.settings.write']],
    ['people.performance.auto_finalise_days', ['performance.manage', 'admin.settings.write']],
    ['tax.vat_rate', ['settings.finance.write', 'admin.settings.write']],
  ])('%s is saved by %j', (key, editors) => {
    expect(settingEditors(key)).toEqual(editors);
  });

  it('ANY_SETTING_EDITORS contains the five People permissions', () => {
    for (const permission of [
      'people.retention.manage',
      'attendance.config.manage',
      'expense.config.manage',
      'leave.config.manage',
      'performance.manage',
    ] as const) {
      expect(ANY_SETTING_EDITORS).toContain(permission);
    }
  });

  it('no People key is tenant-wide', async () => {
    // settingScope reads the database only for a tenant-wide key; this handle throws if it is touched.
    const untouched = new Proxy(
      {},
      {
        get() {
          throw new Error('queried');
        },
      },
    ) as Db;
    const scope = {
      tenantId: '00000000-0000-4000-8000-000000000001',
      organizationId: '00000000-0000-4000-8000-000000000002',
    };
    for (const key of PEOPLE_KEYS) {
      await expect(settingScope(untouched, scope, key)).resolves.toBe(scope);
    }
  });
});
