import { createHash } from 'node:crypto';

import type { RegisterLine } from './types.js';

/** SHA-256 hex over the lines sorted by employeeId, kind, sourceId (names/people/api.md section 16). */
export function registerDigest(lines: readonly RegisterLine[]): string {
  void lines;
  void createHash;
  throw new Error('not implemented');
}
