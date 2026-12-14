import { test } from '@playwright/test';

import { TIMING_PARTS } from '../helpers/timing-samples';
import { confirmReceiptTiming } from './confirm-receipt';

test(`timing: confirm receipts (part 2 of ${TIMING_PARTS})`, confirmReceiptTiming);
