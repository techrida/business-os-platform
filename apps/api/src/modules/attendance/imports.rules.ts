// Punch identity rules shared by preview, commit and the future push receiver (H28): the hash of the five device fields is
// what makes a re-imported file a no-op, and the Kathmandu day of a punch is what the recalculation queue is keyed by
// (plan names/people/tables.md section 16d).
import { createHash } from 'node:crypto';

import { kathmanduDateString } from '@bos/locale';

import type { ParsedPunch } from './sources/attendance-source';

/** SHA-256 hex of the JSON array [serialNo, deviceUserId, punchedAt ISO UTC, punchType, verifyMode] (ledger
 * tables.md 16d; chief ruling 2026-12-12: JSON, not a pipe join, so a delimiter inside a field cannot collide). */
export function punchPayloadHash(
  serialNo: string,
  punch: Pick<ParsedPunch, 'deviceUserId' | 'punchedAt' | 'punchType' | 'verifyMode'>,
): string {
  return sha256Hex(
    JSON.stringify([
      serialNo,
      punch.deviceUserId,
      punch.punchedAt.toISOString(),
      punch.punchType ?? '',
      punch.verifyMode ?? '',
    ]),
  );
}

/** SHA-256 hex over the sorted hashes joined with '\n'; null for none. */
export function rowsDigest(payloadHashes: readonly string[]): string | null {
  if (payloadHashes.length === 0) return null;
  return sha256Hex([...payloadHashes].sort().join('\n'));
}

export function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** Kathmandu days of a punch list, distinct, ascending. */
export function punchDays(punchedAt: readonly Date[]): string[] {
  return [...new Set(punchedAt.map((date) => kathmanduDateString(date)))].sort();
}
