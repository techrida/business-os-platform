import {
  EMPLOYEE_BANK_ACCOUNT_STATUSES,
  EMPLOYEE_GENDERS,
  EMPLOYEE_IDENTIFIER_KINDS,
  EMPLOYEE_STATUSES,
  EMPLOYMENT_TYPES,
} from '@bos/contracts';
import { expect, it } from 'vitest';

import {
  EMPLOYEE_BANK_ACCOUNT_STATUS_LABELS,
  EMPLOYEE_GENDER_LABELS,
  EMPLOYEE_IDENTIFIER_KIND_LABELS,
  EMPLOYEE_STATUS_LABELS,
  EMPLOYMENT_TYPE_LABELS,
} from './people';

it('every employee enum value has a label', () => {
  const pairs: [readonly string[], Readonly<Record<string, string>>][] = [
    [EMPLOYEE_STATUSES, EMPLOYEE_STATUS_LABELS],
    [EMPLOYMENT_TYPES, EMPLOYMENT_TYPE_LABELS],
    [EMPLOYEE_GENDERS, EMPLOYEE_GENDER_LABELS],
    [EMPLOYEE_IDENTIFIER_KINDS, EMPLOYEE_IDENTIFIER_KIND_LABELS],
    [EMPLOYEE_BANK_ACCOUNT_STATUSES, EMPLOYEE_BANK_ACCOUNT_STATUS_LABELS],
  ];
  for (const [values, labels] of pairs) {
    for (const value of values) expect(labels[value]?.trim(), value).toBeTruthy();
  }
  expect(EMPLOYMENT_TYPE_LABELS.part_time).toBe('Part time');
  expect(EMPLOYEE_IDENTIFIER_KIND_LABELS.pan).toBe('PAN');
});
