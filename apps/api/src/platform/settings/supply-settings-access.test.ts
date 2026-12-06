// Who may save the Supply settings and the two vendor switches (P7, S00): none is in KEY_EDITORS or
// KEY_PREFIX_EDITORS, so each needs admin.settings.write. Pure, no database.
// Run with: pnpm --filter @bos/api exec vitest run src/platform/settings/supply-settings-access.test.ts
import { SETTING_KEYS, type SettingKey } from '@bos/contracts';
import { describe, expect, it } from 'vitest';

import { settingEditors } from './settings-access';

const SUPPLY_KEYS: readonly string[] = [
  'procurement.min_quotes.exempt_below_npr',
  'procurement.match.tax_npr',
  'procurement.po_default_terms',
  'procurement.po_ack_reminder_days',
  'inventory.adjustment.management_npr',
  'inventory.count.blind_default',
  'outbound.vendor_emails',
  'outbound.vendor_payment_status',
];

describe('Supply settings editors (P7)', () => {
  it.each(SUPPLY_KEYS)('%s is changed only with admin.settings.write', (key: string) => {
    expect(SETTING_KEYS as readonly string[]).toContain(key);
    expect(settingEditors(key as SettingKey)).toEqual(['admin.settings.write']);
  });
});
