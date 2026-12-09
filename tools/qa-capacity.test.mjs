import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QA_SHARD_FLOOR, shardCount } from './qa-capacity.mjs';

test('reserves two slots, respects the ceiling, never goes below three and degrades on unknown capacity', () => {
  assert.deepEqual(
    [0, 5, 12, 17, 19, undefined].map((n) => shardCount(n)),
    [14, 13, 6, 3, 3, 4],
  );
  assert.equal(shardCount(0, 10), 10);
});

test('the floor is three and wins over a lower ceiling', () => {
  assert.equal(QA_SHARD_FLOOR, 3);
  assert.equal(shardCount(19, 6), 3);
  assert.equal(shardCount(0, 2), 3);
  assert.equal(shardCount(-1), 4);
});
