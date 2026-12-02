import { test } from '@playwright/test';

import { TIMING_PARTS } from '../helpers/timing-samples';
import { saveQuotationTiming } from './save-quotation';

test(`timing: save new quotation drafts (part 3 of ${TIMING_PARTS})`, saveQuotationTiming);
