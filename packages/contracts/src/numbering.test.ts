import { describe, expect, it } from 'vitest';

import {
  EMPLOYEE_NUMBER_PATTERN_DEFAULT,
  SETTINGS,
  SETTING_DEFAULTS,
  formatNumberPattern,
  matchNumberPattern,
  parseNumberPattern,
  previewNumberPattern,
} from './index.js';

describe('number patterns', () => {
  it('uses the employee default E-{SEQ:4}', () => {
    expect(SETTING_DEFAULTS['numbering.employee_pattern']).toBe(EMPLOYEE_NUMBER_PATTERN_DEFAULT);
    expect(EMPLOYEE_NUMBER_PATTERN_DEFAULT).toBe('E-{SEQ:4}');
    expect(parseNumberPattern(EMPLOYEE_NUMBER_PATTERN_DEFAULT)).toMatchObject({
      seqPad: 4,
      usesFiscalYear: false,
    });
    expect(previewNumberPattern(EMPLOYEE_NUMBER_PATTERN_DEFAULT)).toBe('E-0001');
    expect(formatNumberPattern(EMPLOYEE_NUMBER_PATTERN_DEFAULT, 42)).toBe('E-0042');
    expect(matchNumberPattern(EMPLOYEE_NUMBER_PATTERN_DEFAULT, 'E-0005')).toBe(5);
    expect(matchNumberPattern(EMPLOYEE_NUMBER_PATTERN_DEFAULT, 'E-5')).toBeNull();
  });

  it('supports an optional fiscal year token', () => {
    const pattern = 'EMP-{FY}-{SEQ:5}';
    expect(parseNumberPattern(pattern)).toMatchObject({ seqPad: 5, usesFiscalYear: true });
    expect(formatNumberPattern(pattern, 7, '2082/83')).toBe('EMP-2082/83-00007');
    expect(matchNumberPattern(pattern, 'EMP-2082/83-00007', '2082/83')).toBe(7);
    expect(matchNumberPattern(pattern, 'EMP-2081/82-00007', '2082/83')).toBeNull();
  });

  it('refuses unsafe or malformed patterns', () => {
    for (const bad of [
      '',
      'E-0001',
      '{SEQ:0}',
      '{SEQ:9}',
      '{SEQ:4}-{SEQ:4}',
      '{FY}-{FY}-{SEQ:4}',
      'E-{SEQ:4};drop table',
      'E {SEQ:4}',
      'E-{OTHER}-{SEQ:4}',
    ]) {
      expect(parseNumberPattern(bad), bad).toBeNull();
      expect(SETTINGS['numbering.employee_pattern'].safeParse(bad).success, bad).toBe(false);
    }
    expect(SETTINGS['numbering.employee_pattern'].safeParse('E-{FY}-{SEQ:8}').success).toBe(true);
  });
});
