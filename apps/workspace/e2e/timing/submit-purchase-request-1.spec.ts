import { test } from '@playwright/test';

import { TIMING_PARTS } from '../helpers/timing-samples';
import { submitPurchaseRequestTiming } from './submit-purchase-request';

test(`timing: submit purchase requests (part 1 of ${TIMING_PARTS})`, submitPurchaseRequestTiming);
