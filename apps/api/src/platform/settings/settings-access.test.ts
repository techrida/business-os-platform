import { describe, expect, it } from 'vitest';

import {
  ADMIN_SETTINGS_EDITORS,
  FINANCE_SETTINGS_EDITORS,
  settingEditors,
} from './settings-access';

describe('settingEditors for the Finance keys (F00)', () => {
  it('opens the Finance keys to the finance editors and keeps the rest admin-only', () => {
    expect(settingEditors('gl.period_close_target_days')).toEqual(FINANCE_SETTINGS_EDITORS);
    expect(settingEditors('payables.bank_file_format_confirmed')).toEqual(FINANCE_SETTINGS_EDITORS);
    expect(settingEditors('tax.vat_filing_enabled')).toEqual(FINANCE_SETTINGS_EDITORS);
    expect(settingEditors('currency.enabled')).toEqual(ADMIN_SETTINGS_EDITORS);
    expect(settingEditors('approvals.enforce_same_person_block')).toEqual(ADMIN_SETTINGS_EDITORS);
  });
});
