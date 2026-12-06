import type { RfqComparisonView } from '@bos/contracts';
import type { NumberSystems } from '@bos/locale';

export interface CompareProps {
  view: RfqComparisonView;
  numberSystems: NumberSystems;
}

export function diffText(_npr: string | null, _pct: string | null, _ns: NumberSystems): string {
  return '';
}

export function CompareLines(_props: CompareProps) {
  return null;
}
