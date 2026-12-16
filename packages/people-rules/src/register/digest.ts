import { createHash } from 'node:crypto';

import type { RegisterLine } from './types.js';

/** SHA-256 hex over the lines sorted by employeeId, kind, sourceId (names/people/api.md section 16). */
export function registerDigest(lines: readonly RegisterLine[]): string {
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const sorted = [...lines].sort(
    (a, b) =>
      compare(a.employeeId, b.employeeId) ||
      compare(a.kind, b.kind) ||
      compare(a.sourceId ?? '', b.sourceId ?? ''),
  );
  const text = sorted
    .map((l) =>
      JSON.stringify([
        l.employeeId,
        l.kind,
        l.unit,
        l.quantity,
        l.amountNpr,
        l.sourceType,
        l.sourceId,
        l.note,
      ]),
    )
    .join('\n');
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
