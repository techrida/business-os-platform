import { test } from '@playwright/test';

import { TIMING_PARTS } from '../helpers/timing-samples';
import { openCommercialDashboardTiming } from './open-commercial-dashboard';

test(
  `timing: open the commercial dashboard (part 3 of ${TIMING_PARTS})`,
  openCommercialDashboardTiming,
);
