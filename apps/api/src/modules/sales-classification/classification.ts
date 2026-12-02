import type { LineClassificationIssue, SettingValue, SupplyKind, SupplyType } from '@bos/contracts';

export interface ClassifiableInput {
  description: string;
  uom: string;
  kind?: SupplyKind | undefined;
  hsCode?: string | undefined;
}

type Policy = SettingValue<'tax.hs_code'>;
export interface LineClassification {
  uom: string;
  supplyKind: SupplyKind | null;
  hsCode: string | null;
  hsDescription: string | null;
}

interface Lists {
  activeHs: ReadonlyMap<string, string>;
  policy: Policy;
}

export function lumpLine(header: SupplyType | null) {
  return { supplyKind: header === 'mixed' ? null : header, hsCode: null, hsDescription: null };
}

export function resolveLines(
  header: SupplyType | null,
  inputs: readonly ClassifiableInput[],
  lists: Lists,
) {
  const issues: LineClassificationIssue[] = [];
  const lines: LineClassification[] = [];
  for (const [index, input] of inputs.entries()) {
    const lineNo = index + 1;
    const uom = input.uom;
    const supplyKind = header === 'mixed' ? (input.kind ?? null) : header;
    if (header === 'mixed' ? !input.kind : input.kind !== undefined && input.kind !== header) {
      issues.push({ lineNo, code: 'line_kind_mismatch' });
    }
    const hsCode = input.hsCode ?? null;
    const hsDescription = hsCode === null ? null : (lists.activeHs.get(hsCode) ?? null);
    if (hsCode !== null) {
      if (supplyKind !== 'goods' || lists.policy.mode === 'off')
        issues.push({ lineNo, code: 'hs_code_not_allowed' });
    } else if (supplyKind === 'goods' && lists.policy.mode === 'required') {
      issues.push({ lineNo, code: 'hs_code_required' });
    }
    lines.push({ uom, supplyKind, hsCode, hsDescription });
  }
  return issues.length ? { ok: false as const, issues } : { ok: true as const, lines };
}

export type GateOrigin = 'authored' | 'derived';
export type StoredLine = Pick<LineClassification, 'supplyKind' | 'hsCode'> & { lineNo: number };

export function gateIssues(
  origin: GateOrigin,
  lines: readonly StoredLine[],
  policy: Policy,
): LineClassificationIssue[] {
  if (origin === 'derived' || policy.mode !== 'required') return [];
  return lines
    .filter((line) => line.supplyKind === 'goods' && line.hsCode === null)
    .map(({ lineNo }) => ({ lineNo, code: 'hs_code_required' }));
}

export function preserveLineClassification<T extends { lineNo: number }>(
  repriced: readonly T[],
  stored: readonly (Omit<LineClassification, 'uom'> & { lineNo: number })[],
) {
  const byNo = new Map(stored.map((line) => [line.lineNo, line]));
  return repriced.map((line) => {
    const { supplyKind, hsCode, hsDescription } = byNo.get(line.lineNo)!;
    return { ...line, supplyKind, hsCode, hsDescription };
  });
}
