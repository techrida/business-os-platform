// The dev seed (tools/seed-zitadel) cannot import apps/api, so it writes the name_norm of each demo customer from a
// constant instead of calling normalizeName. This test is the drift alarm: if either side changes alone, it fails. The
// names live in a small import-free module of the tool.
import { describe, expect, it } from 'vitest';

import {
  DEV_CUSTOMER_LEGAL_NAME,
  DEV_CUSTOMER_NAME_NORM,
  DEV_FOREIGN_CUSTOMER_NAME,
  DEV_FOREIGN_CUSTOMER_NAME_NORM,
} from '../../../../../tools/seed-zitadel/src/demo-names';

import { normalizeName } from './customers.normalize';

describe('seed customer names', () => {
  it('the seeded name_norm of each demo customer is what normalizeName makes of its legal name', () => {
    expect(normalizeName(DEV_CUSTOMER_LEGAL_NAME)).toBe(DEV_CUSTOMER_NAME_NORM);
    expect(normalizeName(DEV_FOREIGN_CUSTOMER_NAME)).toBe(DEV_FOREIGN_CUSTOMER_NAME_NORM);
  });
});
