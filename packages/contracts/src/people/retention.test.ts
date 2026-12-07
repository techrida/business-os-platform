// Retention contracts (P7 unit H05). The enum parity with @bos/db (C1) lives in
// apps/api/src/modules/people-retention/retention.enums.test.ts, because @bos/contracts does not depend on @bos/db.
import { describe, expect, it } from 'vitest';

import { SETTING_DEFAULTS, SETTINGS } from '../settings.js';
import { RETENTION_DATA_CLASSES, retentionSettingKey } from './retention.js';

describe('retention contracts', () => {
  it('C2 every data class has a retention setting key with an empty default', () => {
    for (const dataClass of RETENTION_DATA_CLASSES) {
      const key = retentionSettingKey(dataClass);
      expect(SETTING_DEFAULTS[key], key).toBeNull();
      expect(SETTINGS[key].safeParse(6).success, key).toBe(true);
    }
  });
});
