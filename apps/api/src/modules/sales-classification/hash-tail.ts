import type { SupplyType } from '@bos/contracts';
import type { LineClassification } from './classification';

export function lineTail(line: Omit<LineClassification, 'uom'>) {
  return line.supplyKind == null && line.hsCode == null && line.hsDescription == null
    ? []
    : [line.supplyKind, line.hsCode, line.hsDescription];
}

export function headerTail(header: { supplyType: SupplyType | null }) {
  return header.supplyType == null ? {} : { supplyType: header.supplyType };
}
