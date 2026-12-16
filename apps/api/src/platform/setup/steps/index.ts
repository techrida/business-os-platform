import type { SetupStep } from '../setup-step';
import { sortSetupSteps } from '../setup.rules';
import { FINANCE_SETUP_STEPS } from './finance';
import { PEOPLE_SETUP_STEPS } from './people';
import { PLATFORM_SETUP_STEPS } from './platform';
import { SUPPLY_SETUP_STEPS } from './supply';

export const SETUP_STEPS: readonly SetupStep[] = sortSetupSteps([
  PLATFORM_SETUP_STEPS,
  FINANCE_SETUP_STEPS,
  PEOPLE_SETUP_STEPS,
  SUPPLY_SETUP_STEPS,
]);
