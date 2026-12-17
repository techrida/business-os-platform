import { test } from '@playwright/test';

import { TIMING_PARTS } from '../helpers/timing-samples';
import { dispatchDeliveryTiming } from './dispatch-delivery';

test(`timing: dispatch delivery orders (part 1 of ${TIMING_PARTS})`, async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(900_000);
  await dispatchDeliveryTiming({ browser, baseURL });
});
