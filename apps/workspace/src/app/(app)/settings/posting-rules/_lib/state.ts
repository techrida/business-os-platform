import type { PostingRuleSetStatus } from '@bos/contracts';

import type { KeyedFormState } from '../../action-state';

export interface RulesFormState extends KeyedFormState {
  status?: PostingRuleSetStatus;
}

export const initialRulesFormState = (key: string): RulesFormState => ({ key });
