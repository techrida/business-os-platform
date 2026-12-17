// Pure rules of payroll runs (P7 unit F30): totals, config hash, posting components and state transitions.
import { createHash } from 'node:crypto';

import type {
  PayrollComponentKind,
  PayrollRunStatus,
  PayrollRunTotals,
  PayslipRowDto,
  PostingComponent,
} from '@bos/contracts';
import type { payslips } from '@bos/db';
import { Dec, moneyToString, parseMoney } from '@bos/money-rules';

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
  let gross = new Dec(0);
  let deductions = new Dec(0);
  let net = new Dec(0);
  let employerContributions = new Dec(0);
  for (const slip of payslips) {
    gross = gross.plus(parseMoney(slip.gross));
    deductions = deductions.plus(parseMoney(slip.deductions));
    net = net.plus(parseMoney(slip.net));
  }
  for (const line of lines) {
    if (line.kind === 'employer_contribution') {
      employerContributions = employerContributions.plus(parseMoney(line.amount));
    }
  }
  return {
    gross: moneyToString(gross),
    deductions: moneyToString(deductions),
    employerContributions: moneyToString(employerContributions),
    net: moneyToString(net),
    employees: payslips.length,
  };
}

export function configHash(parts: {
  versionIds: readonly string[];
  tableIds: readonly string[];
  registerId: string;
  registerVersion: number;
  salaryIds: readonly string[];
}): string {
  const payload = JSON.stringify({
    v: [...parts.versionIds].sort(),
    t: [...parts.tableIds].sort(),
    r: parts.registerId,
    rv: parts.registerVersion,
    s: [...parts.salaryIds].sort(),
  });
  return createHash('sha256').update(payload).digest('hex');
}

export function lockedEventComponents(
  totals: readonly ComponentTotal[],
  netTotal: string,
): PostingComponent[] {
  const components: PostingComponent[] = [];
  const ordered = [...totals].sort((a, b) =>
    a.componentId < b.componentId ? -1 : a.componentId > b.componentId ? 1 : 0,
  );
  for (const total of ordered) {
    const parsed = parseMoney(total.amount);
    if (!parsed.gt(0)) continue;
    const amount = moneyToString(parsed);
    if (total.kind === 'recovery') {
      components.push({ key: 'advance_recovery', amount, amountNpr: amount });
      continue;
    }
    const key =
      total.kind === 'earning'
        ? 'earning'
        : total.kind === 'employer_contribution'
          ? 'employer_contribution'
          : 'deduction';
    components.push({
      key,
      amount,
      amountNpr: amount,
      link: { ownerType: 'payroll_component', ownerId: total.componentId },
    });
  }
  const net = parseMoney(netTotal);
  if (net.gt(0)) {
    const amount = moneyToString(net);
    components.push({ key: 'net_pay', amount, amountNpr: amount });
  }
  return components;
}

export function canTransition(
  status: PayrollRunStatus,
  command: 'calculate' | 'submit' | 'cancel' | 'supersede' | 'approve' | 'return',
): boolean {
  switch (command) {
    case 'calculate':
      return status === 'draft' || status === 'calculated';
    case 'submit':
      return status === 'calculated';
    case 'cancel':
      return status === 'draft' || status === 'calculated';
    case 'supersede':
      return status === 'locked';
    case 'approve':
    case 'return':
      return status === 'pending_approval';
  }
}

export function toPayslipRowDto(row: {
  payslip: typeof payslips.$inferSelect;
  employeeName: string;
  employeeCode: string;
  periodName: string;
}): PayslipRowDto {
  const p = row.payslip;
  return {
    id: p.id,
    runId: p.runId,
    employeeId: p.employeeId,
    gross: p.gross,
    deductions: p.deductions,
    net: p.net,
    status: p.status,
    documentId: p.documentId,
    publishedAt: p.publishedAt?.toISOString() ?? null,
    publishedBy: p.publishedBy,
    unpublishedAt: p.unpublishedAt?.toISOString() ?? null,
    unpublishReason: p.unpublishReason,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    employeeName: row.employeeName,
    employeeCode: row.employeeCode,
    periodName: row.periodName,
  };
}
