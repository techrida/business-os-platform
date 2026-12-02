import { test } from '@playwright/test';

import { TIMING_PARTS } from '../helpers/timing-samples';
import { submitPurchaseRequestTiming } from './submit-purchase-request';

test(`timing: submit purchase requests (part 2 of ${TIMING_PARTS})`, submitPurchaseRequestTiming);
