import { test } from '@playwright/test';

import { TIMING_PARTS } from '../helpers/timing-samples';
import { openCommercialDashboardTiming } from './open-commercial-dashboard';

test(
  `timing: open the commercial dashboard (part 2 of ${TIMING_PARTS})`,
  openCommercialDashboardTiming,
);
