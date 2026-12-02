import { test } from '@playwright/test';

import { TIMING_PARTS } from '../helpers/timing-samples';
import { recordPaymentTiming } from './record-payment';

test(`timing: record payments (part 2 of ${TIMING_PARTS})`, recordPaymentTiming);
