// Pure rules of payroll runs (P7 unit F30): totals, config hash, posting components and state transitions.
import { createHash } from 'node:crypto';

import type {
  PayrollComponentKind,
  PayrollRunStatus,
  PayrollRunTotals,
  PostingComponent,
} from '@bos/contracts';
import { moneyToString, parseMoney } from '@bos/money-rules';

export const EMPTY_TOTALS: PayrollRunTotals = {
  gross: '0.00',
  deductions: '0.00',
  employerContributions: '0.00',
  net: '0.00',
  employees: 0,
};

export interface ComponentTotal {
  componentId: string;
  kind: PayrollComponentKind;
  amount: string;
}

export function runTotals(
  payslips: readonly { gross: string; deductions: string; net: string }[],
  lines: readonly { kind: PayrollComponentKind; amount: string }[],
): PayrollRunTotals {
  throw new Error('not implemented');
}

export function configHash(parts: {
  versionIds: readonly string[];
  tableIds: readonly string[];
  registerId: string;
  registerVersion: number;
  salaryIds: readonly string[];
}): string {
  throw new Error('not implemented');
}

export function lockedEventComponents(
  totals: readonly ComponentTotal[],
  netTotal: string,
): PostingComponent[] {
  throw new Error('not implemented');
}

export function canTransition(
  status: PayrollRunStatus,
  command: 'calculate' | 'submit' | 'cancel' | 'supersede' | 'approve' | 'return',
): boolean {
  throw new Error('not implemented');
}
