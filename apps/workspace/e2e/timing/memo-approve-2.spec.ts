import { test } from '@playwright/test';

import { TIMING_PARTS } from '../helpers/timing-samples';
import { memoApproveTiming } from './memo-approve';

test(
  `timing: submit memos and approve their first step (part 2 of ${TIMING_PARTS})`,
  memoApproveTiming,
);
